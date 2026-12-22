# Part of Odoo. See LICENSE file for full copyright and licensing details.

import asyncio
import itertools
import json
import random
import re
import socket
import struct
from dataclasses import dataclass
from time import monotonic

_LOOPBACK = '127.0.0.1'
_BLOCK = 8192
_ARMED_LIMIT = 16 * 1024 * 1024
_TOKEN = re.compile(rb"[!#$%&'*+.^_`|~0-9A-Za-z-]+")
_ROUTE = re.compile(
    r'/crm/offline/(?:lost|message_post|call_kw/(?:crm\.lead[/.](?:web_save(?:_multi)?|web_unlink|action_(?:un)?archive)'
    r'|mail\.activity[/.]action_feedback)|call_button/crm\.lead[/.]action_(?:set_won_rainbowman|restore))',
)
_OP = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
_TRACE_ID = re.compile(r'(?!0{32})[0-9a-f]{32}')
_PARENT_SPAN = re.compile(r'(?!0{16})[0-9a-f]{16}')
_REQUEST_TAG = 'crm_gate_request'
_FAULTS = {'pass', 'drop_before_forward', 'drop_after_reply', 'hold_before_forward', 'hold_reply', 'duplicate'}


@dataclass(frozen=True)
class ProxyEvent:
    """Correlate transport events without recording request or response content."""

    index: int
    timestamp: float
    kind: str
    request_id: int | None = None
    route: str | None = None
    op: str | None = None
    copy: int | None = None
    status: int | None = None
    detail: str | None = None
    trace_id: str | None = None
    parent_span_id: str | None = None
    rpc_id: int | None = None
    reply: str | None = None


@dataclass(frozen=True)
class _Attempt:
    route: str
    op: str
    trace_id: str
    parent_span_id: str
    rpc_id: int


@dataclass(frozen=True)
class _Fault:
    route: str
    op: str
    kind: str


class _FramingError(Exception):
    """Describe unsupported wire framing without quoting wire data."""


async def _head(reader):
    try:
        raw = await reader.readuntil(b'\r\n\r\n')
    except asyncio.IncompleteReadError as exc:
        if exc.partial:
            message = 'Incomplete HTTP headers.'
            raise _FramingError(message) from None
        return None
    start, *lines = raw[:-4].split(b'\r\n')
    headers = {}
    for line in lines:
        name, sep, value = line.partition(b':')
        if not sep or not _TOKEN.fullmatch(name):
            message = 'Invalid HTTP header.'
            raise _FramingError(message)
        headers.setdefault(name.lower(), []).append(value.strip(b' \t'))
    return raw, start, headers


def _connection(headers):
    return {token.strip().lower() for value in headers.get(b'connection', ()) for token in value.split(b',')}


def _body_size(headers, default):
    transfer = headers.get(b'transfer-encoding')
    length = headers.get(b'content-length')
    if transfer:
        if length or [value.lower() for value in transfer] != [b'chunked']:
            message = 'Unsupported HTTP transfer encoding.'
            raise _FramingError(message)
        return -1
    if length:
        if len(length) != 1 or not re.fullmatch(rb'[0-9]{1,19}', length[0]):
            message = 'Invalid HTTP content length.'
            raise _FramingError(message)
        return int(length[0])
    return default


async def _body(reader, size):
    while size is None or size > 0:
        data = await reader.read(_BLOCK if size is None else min(size, _BLOCK))
        if not data:
            if size is not None:
                message = 'Incomplete HTTP body.'
                raise _FramingError(message)
            return
        yield data, data
        if size is not None:
            size -= len(data)
    if size != -1:
        return
    while True:
        line = await reader.readuntil(b'\r\n')
        digits = line[:-2].split(b';', 1)[0]
        if not re.fullmatch(rb'[0-9a-fA-F]{1,16}', digits):
            message = 'Invalid HTTP chunk size.'
            raise _FramingError(message)
        yield line, b''
        size = int(digits, 16)
        if not size:
            break
        async for part in _body(reader, size):
            yield part
        end = await reader.readexactly(2)
        if end != b'\r\n':
            message = 'Missing HTTP chunk end.'
            raise _FramingError(message)
        yield end, b''
    while True:
        trailer = await reader.readuntil(b'\r\n')
        yield trailer, b''
        if trailer == b'\r\n':
            return


def _offline_rpc(body):
    try:
        data = json.loads(body)
        envelope = data['params']['offline']
        if data['jsonrpc'] == '2.0' and data['method'] == 'call' and type(data['id']) is int and isinstance(envelope, dict):
            return data['id'], envelope
    except (ValueError, TypeError, KeyError, RecursionError):
        pass
    return None, {}


def _observed_attempt(route, rpc_id, envelope):
    trace = envelope.get('trace')
    if not isinstance(trace, dict) or rpc_id is None or not 0 <= rpc_id <= 2**53 - 1:
        return None
    op, trace_id, span = envelope.get('op'), trace.get('trace_id'), trace.get('span_id')
    if all(isinstance(value, str) and pattern.fullmatch(value)
           for value, pattern in ((op, _OP), (trace_id, _TRACE_ID), (span, _PARENT_SPAN))):
        return _Attempt(route, op, trace_id, span, rpc_id)
    return None


def _classified_reply(body, attempt):
    try:
        data = json.loads(body)
    except (ValueError, RecursionError):
        return 'unmatched'
    if (not isinstance(data, dict) or data.get('jsonrpc') != '2.0' or type(data.get('id')) is not int
            or data['id'] != attempt.rpc_id or ('result' in data) == ('error' in data)):
        return 'unmatched'
    if 'error' in data:
        return 'error' if isinstance(data['error'], dict) else 'unmatched'
    result = data['result']
    if isinstance(result, dict) and 'offline_applied' in result:
        receipt = result['offline_applied']
        return 'receipt' if isinstance(receipt, dict) and receipt.get('key') == attempt.op else 'unmatched'
    return 'result'


def _reset(writer):
    sock = writer.get_extra_info('socket')
    if sock is not None and not writer.is_closing():
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))
        except OSError:
            writer.transport.abort()
            return
    writer.transport.abort()


class _Shape:
    def __init__(self, seed, rtt_ms, loss, bandwidth_kbit):
        self.random = random.Random(seed)
        self.delay = rtt_ms / 2000
        self.rate = bandwidth_kbit * 1000 / 8
        self.next_slot = {'up': 0.0, 'down': 0.0}
        self.loss = loss

    async def pace(self, direction, size):
        if self.rate:
            end = max(monotonic(), self.next_slot[direction]) + size / self.rate
            self.next_slot[direction] = end
            await asyncio.sleep(max(0, end - monotonic()))


class FixtureProxy:
    """Link one browser fixture to one loopback Odoo server on the caller's event loop."""

    def __init__(self, upstream_port: int, *, listen_port: int = 0, observe_attempts: bool = False):
        self._upstream_port = upstream_port
        self._listen_port = listen_port
        self._observe_attempts = observe_attempts
        self._server = None
        self._cut = False
        self._writers = set()
        self._clients = set()
        self._ids = itertools.count(1)
        self._events = []
        self._changed = asyncio.Event()
        self._armed = None
        self._holds = {}
        self._shape = None

    @property
    def port(self) -> int:
        if self._server is None:
            message = 'Start the fixture link before reading its port.'
            raise RuntimeError(message)
        return self._server.sockets[0].getsockname()[1]

    @property
    def url(self) -> str:
        return f'http://{_LOOPBACK}:{self.port}'

    @property
    def events(self) -> tuple[ProxyEvent, ...]:
        return tuple(self._events)

    async def start(self):
        if self._server is not None:
            message = 'The fixture link is already open.'
            raise RuntimeError(message)
        self._server = await asyncio.start_server(self._accept, _LOOPBACK, self._listen_port)
        if self.port == self._upstream_port:
            await self.close()
            message = 'The fixture link and Odoo must use different ports.'
            raise ValueError(message)
        return self

    async def close(self):
        if self._server is not None:
            self._server.close()
            self._abort_links()
            await asyncio.gather(*self._clients, return_exceptions=True)
            await self._server.wait_closed()
            self._server = None
        self._armed = None

    async def __aenter__(self):
        return await self.start()

    async def __aexit__(self, *_exc):
        await self.close()

    def arm(self, route: str, op: str, fault: str):
        """Arm the next exact guarded POST for one fault; unrelated requests keep flowing."""
        if fault not in _FAULTS or not _ROUTE.fullmatch(route) or not _OP.fullmatch(op):
            message = 'Choose a guarded route, a fixture operation key and a named fault.'
            raise ValueError(message)
        if self._armed is not None or op in self._holds:
            message = 'A fault is already armed or held for this operation.'
            raise RuntimeError(message)
        self._armed = _Fault(route, op, fault)
        self._emit('armed', fault=self._armed, detail=fault)

    def disarm(self):
        """Cancel a fault that has not matched a request."""
        if self._armed is not None:
            self._emit('disarmed', fault=self._armed, detail=self._armed.kind)
            self._armed = None

    def release(self, op: str):
        if op not in self._holds:
            message = 'No fixture request is held for that operation.'
            raise RuntimeError(message)
        self._holds[op].set()

    def cut(self):
        """Reset open sockets and reject new connections until restore."""
        if not self._cut:
            self._cut = True
            self._emit('cut')
            self._abort_links()

    def restore(self):
        if self._cut:
            self._cut = False
            self._emit('restored')

    def shape(self, *, seed: int, rtt_ms: float = 400, loss: float = 0.01, bandwidth_kbit: int = 256):
        """Pace both directions and seed the fraction of ordinary requests to reset."""
        if not 0 <= loss <= 1 or not 0 <= rtt_ms < float('inf') or bandwidth_kbit < 0:
            message = 'Choose valid fixture link shaping values.'
            raise ValueError(message)
        self._shape = _Shape(seed, rtt_ms, loss, bandwidth_kbit)
        self._emit('shape', detail=f'seed={seed}; rtt_ms={rtt_ms}; loss={loss}; bandwidth_kbit={bandwidth_kbit}')

    def clear_shape(self):
        self._shape = None
        self._emit('shape_cleared')

    async def flap(self, duration: float, *, seed: int):
        """Alternate cuts and restores on a seeded 2 to 10 second schedule."""
        if not 0 < duration < float('inf'):
            message = 'Choose a finite, positive flap duration.'
            raise ValueError(message)
        self.restore()
        schedule = []
        elapsed = 0.0
        rng = random.Random(seed)
        while (elapsed := elapsed + rng.uniform(2, 10)) < duration:
            schedule.append(elapsed)
        offsets = ','.join(format(offset, '.17g') for offset in schedule)
        self._emit('flap', detail=f'seed={seed}; duration={duration}; offsets={offsets}')
        start = monotonic()
        try:
            for index, offset in enumerate(schedule):
                await asyncio.sleep(max(0, start + offset - monotonic()))
                (self.restore if index % 2 else self.cut)()
            await asyncio.sleep(max(0, start + duration - monotonic()))
        finally:
            self.restore()

    async def wait_for(self, kind: str, *, op=None, after: int = 0, copy=None, timeout: float = 10) -> ProxyEvent:
        """Return the first matching event after the given event index."""
        cursor = after
        async with asyncio.timeout(timeout):
            while True:
                for event in self._events[cursor:]:
                    if (event.kind == kind and (op is None or op == event.op)
                            and (copy is None or copy == event.copy)):
                        return event
                cursor = len(self._events)
                await self._changed.wait()

    def _emit(self, kind, request_id=None, fault=None, *, attempt=None, **fields):
        source = attempt or fault
        if attempt:
            fields.update(trace_id=attempt.trace_id, parent_span_id=attempt.parent_span_id, rpc_id=attempt.rpc_id)
        self._events.append(ProxyEvent(len(self._events) + 1, monotonic(), kind, request_id,
                                      route=source.route if source else None, op=source.op if source else None, **fields))
        self._changed.set()
        self._changed = asyncio.Event()

    def _abort_links(self):
        for writer in self._writers:
            _reset(writer)
        for task in self._clients:
            task.cancel()

    def _accept(self, reader, writer):
        if self._cut:
            self._emit('connection_refused')
            _reset(writer)
            return
        self._writers.add(writer)
        task = asyncio.create_task(self._client(reader, writer))
        self._clients.add(task)
        task.add_done_callback(self._clients.discard)
        task.add_done_callback(lambda _: self._close_writer(writer))

    def _close_writer(self, writer):
        self._writers.discard(writer)
        writer.close()

    async def _hold(self, request_id, fault, *, attempt=None, copy=None):
        gate = self._holds[fault.op] = asyncio.Event()
        self._emit('held', request_id, fault, attempt=attempt, copy=copy, detail=fault.kind)
        try:
            await gate.wait()
            self._emit('released', request_id, fault, attempt=attempt, copy=copy, detail=fault.kind)
        finally:
            del self._holds[fault.op]

    async def _write(self, writer, data, direction):
        shape = self._shape
        if not shape or not shape.rate:
            writer.write(data)
            await writer.drain()
            return
        for offset in range(0, len(data), _BLOCK):
            part = data[offset:offset + _BLOCK]
            await shape.pace(direction, len(part))
            writer.write(part)
            await writer.drain()

    async def _latency(self):
        if self._shape and self._shape.delay:
            await asyncio.sleep(self._shape.delay)

    async def _candidate(self, reader, size, method, target, headers):
        armed = self._armed
        media_type = headers.get(b'content-type', [b''])[0].split(b';', 1)[0].strip().lower()
        route = target.decode('ascii', errors='replace')
        observe = self._observe_attempts and _ROUTE.fullmatch(route)
        match = armed and route == armed.route
        if not (match or observe) or method != b'POST' or media_type != b'application/json':
            return None, None, None
        raw = bytearray()
        decoded = bytearray() if size == -1 else raw
        async for data, payload in _body(reader, size):
            raw.extend(data)
            if len(raw) > _ARMED_LIMIT:
                message = 'The fixture RPC request is too large to match.'
                raise _FramingError(message)
            if size == -1:
                decoded.extend(payload)
        rpc_id, envelope = _offline_rpc(decoded)
        fault = None
        if match and self._armed is armed and envelope.get('op') == armed.op:
            self._armed = None
            fault = armed
        return raw, fault, _observed_attempt(route, rpc_id, envelope) if observe else None

    async def _client(self, reader, writer):
        while True:
            request_id = next(self._ids)
            try:
                head = await _head(reader)
                if head is None:
                    return
                if not await self._request(reader, writer, request_id, head):
                    return
            except (_FramingError, asyncio.IncompleteReadError, asyncio.LimitOverrunError) as exc:
                self._record_framing(request_id, None, None, exc)
                _reset(writer)
                return
            except OSError:
                self._emit('browser_disconnected', request_id)
                return

    def _record_framing(self, request_id, fault, copy, exc, *, attempt=None):
        detail = str(exc) if isinstance(exc, _FramingError) else 'Incomplete or oversized HTTP framing.'
        self._emit('framing_error', request_id, fault, attempt=attempt, copy=copy, detail=detail)

    async def _request(self, reader, writer, request_id, head):
        raw, start, headers = head
        method, _, rest = start.partition(b' ')
        target, _, version = rest.partition(b' ')
        if version != b'HTTP/1.1' or not _TOKEN.fullmatch(method) or not re.fullmatch(rb'/[^\x00-\x20\x7f]*', target):
            message = 'Expected an HTTP/1.1 origin request.'
            raise _FramingError(message)
        if b'expect' in headers:
            message = 'HTTP Expect is not supported on the fixture link.'
            raise _FramingError(message)
        size = _body_size(headers, 0)
        connection = _connection(headers)
        websocket = b'upgrade' in connection and headers.get(b'upgrade', [b''])[0].lower() == b'websocket'
        buffered, fault, attempt = await self._candidate(reader, size, method, target, headers)
        if fault or attempt:
            self._emit('received', request_id, fault, attempt=attempt)
        if fault:
            if fault.kind == 'drop_before_forward':
                self._emit('dropped', request_id, fault, attempt=attempt, detail=fault.kind)
                _reset(writer)
                return False
            if fault.kind == 'hold_before_forward':
                await self._hold(request_id, fault, attempt=attempt)
        elif self._shape and self._shape.random.random() < self._shape.loss:
            self._emit('dropped', request_id, attempt=attempt, detail='seeded_loss')
            _reset(writer)
            return False
        request = (raw, method, size, buffered, websocket, attempt)
        primary = self._exchange(request, request_id, fault, 1, reader, writer)
        if fault and fault.kind == 'duplicate':
            async with asyncio.TaskGroup() as copies:
                first = copies.create_task(primary)
                copies.create_task(self._exchange(request, request_id, fault, 2, None, None))
            reusable = first.result()
        else:
            reusable = await primary
        if not reusable and not writer.is_closing() and not reader.at_eof():
            writer.close()
        return reusable and b'close' not in connection

    async def _exchange(self, request, request_id, fault, copy, reader, writer):
        raw, method, size, buffered, websocket, attempt = request
        if attempt:
            target = f'{attempt.route}?{_REQUEST_TAG}={request_id}.{copy}'.encode('ascii')
            raw = b'POST ' + target + b' HTTP/1.1\r\n' + raw.split(b'\r\n', 1)[1]
        upstream = None
        try:
            await self._latency()
            response, upstream = await asyncio.open_connection(_LOOPBACK, self._upstream_port)
            self._writers.add(upstream)
            await self._write(upstream, raw, 'up')
            if buffered is not None:
                await self._write(upstream, buffered, 'up')
            else:
                async for data, _ in _body(reader, size):
                    await self._write(upstream, data, 'up')
            if not fault and not attempt:
                self._emit('received', request_id)
            self._emit('forwarded', request_id, fault, attempt=attempt, copy=copy)
            return await self._reply(response, upstream, reader, writer, method, websocket, request_id, fault, copy,
                                     attempt=attempt)
        except (_FramingError, asyncio.IncompleteReadError, asyncio.LimitOverrunError) as exc:
            self._record_framing(request_id, fault, copy, exc, attempt=attempt)
        except OSError:
            self._emit('upstream_disconnected', request_id, fault, attempt=attempt, copy=copy)
        finally:
            if upstream is not None:
                self._close_writer(upstream)
        if writer is not None:
            _reset(writer)
        return False

    async def _tunnel(self, upstream, server, reader, browser):
        async def pump(source, target, direction):
            while data := await source.read(_BLOCK):
                await self._write(target, data, direction)

        tasks = [asyncio.create_task(pump(upstream, browser, 'down')), asyncio.create_task(pump(reader, server, 'up'))]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def _reply(self, response, upstream, reader, writer, method, websocket, request_id, fault, copy, *, attempt=None):
        mode = fault.kind if fault else None
        held = bytearray() if mode == 'hold_reply' else None
        deliver = writer is not None and mode != 'drop_after_reply'
        started = False
        fields = {'copy': copy, 'attempt': attempt}

        async def send(data):
            nonlocal deliver, started
            if not deliver:
                return
            if not started:
                await self._latency()
                started = True
            if reader.at_eof() or writer.is_closing():
                deliver = False
            else:
                try:
                    await self._write(writer, data, 'down')
                except OSError:
                    deliver = False
            if not deliver:
                self._emit('browser_disconnected', request_id, fault, **fields)

        async def output(data):
            if held is None:
                await send(data)
            else:
                held.extend(data)
                if len(held) > _ARMED_LIMIT:
                    message = 'The fixture RPC reply is too large to hold.'
                    raise _FramingError(message)

        while True:
            head = await _head(response)
            if head is None:
                raise ConnectionError
            raw, line, headers = head
            version, _, tail = line.partition(b' ')
            status_bytes = tail.partition(b' ')[0]
            if version not in (b'HTTP/1.0', b'HTTP/1.1') or not re.fullmatch(rb'[1-5][0-9]{2}', status_bytes):
                message = 'Invalid HTTP response status.'
                raise _FramingError(message)
            status = int(status_bytes)
            if status == 101:
                upgrade = headers.get(b'upgrade', [b''])[0].lower()
                if not websocket or b'upgrade' not in _connection(headers) or upgrade != b'websocket':
                    message = 'Unsupported HTTP upgrade.'
                    raise _FramingError(message)
                self._emit('upstream_response_complete', request_id, fault, copy=copy, status=status)
                await output(raw)
                if deliver:
                    self._emit('browser_delivery', request_id, fault, copy=copy, status=status)
                    await self._tunnel(response, upstream, reader, writer)
                return False
            if status >= 200:
                break
            await output(raw)
        size = 0 if method == b'HEAD' or status in (204, 304) else _body_size(headers, None)
        await output(raw)
        body = bytearray() if attempt else None
        async for data, payload in _body(response, size):
            if body is not None:
                if len(body) + len(payload) <= _ARMED_LIMIT:
                    body.extend(payload)
                else:
                    body = None
            await output(data)
        reply = (_classified_reply(body, attempt) if body is not None else 'unmatched') if attempt else None
        self._emit('upstream_response_complete', request_id, fault, status=status, reply=reply, **fields)
        if mode == 'drop_after_reply':
            self._emit('dropped', request_id, fault, status=status, detail=mode, **fields)
            _reset(writer)
            return False
        if held is not None:
            await self._hold(request_id, fault, attempt=attempt, copy=copy if attempt else None)
            await send(held)
        if deliver:
            self._emit('browser_delivery', request_id, fault, status=status, reply=reply, **fields)
        connection = _connection(headers)
        return deliver and size is not None and b'close' not in connection and (
            version == b'HTTP/1.1' or b'keep-alive' in connection
        )
