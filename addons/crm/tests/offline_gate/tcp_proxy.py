# Part of Odoo. See LICENSE file for full copyright and licensing details.

import asyncio
import itertools
import json
import random
import re
import socket
import struct
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from time import monotonic

if __name__ == '__main__':
    import sys

    guidance = 'For gate options, run: python addons/crm/tests/offline_gate/run_gate.py --help\n'
    if sys.argv[1:] in (['-h'], ['--help']):
        sys.stdout.write(f'usage: python tcp_proxy.py (-h | --help)\n{guidance}')
        raise SystemExit(0)
    sys.stderr.write(f'tcp_proxy.py does not run the gate directly.\n{guidance}')
    raise SystemExit(2)

_LOOPBACK = '127.0.0.1'
_BLOCK = 8192
_SEGMENT = 1460
_MAX_CLIENTS = 32
_MAX_EVENTS = 100_000
_ARMED_LIMIT = 16 * 1024 * 1024
_TOKEN = re.compile(rb"[!#$%&'*+.^_`|~0-9A-Za-z-]+")
_FIELD_VALUE = re.compile(rb'[\t\x20-\x7e\x80-\xff]*')
_TARGET = re.compile(rb"/(?!/)(?:[A-Za-z0-9._~!$&'()*+,;=:@/?-]|%[0-9A-Fa-f]{2})*")
_CHUNK = re.compile(rb'[0-9a-fA-F]{1,16}\r\n')
_LEAD_READ = '/web/dataset/call_kw/crm.lead/web_read'
CRM_PIPELINE_READ = '/web/dataset/call_kw/crm.lead/web_read_group'
_GUARDED = re.compile(r'/crm/offline/(?:lost|message_post|call_(?:kw|button)/.+)')
_ROUTE = re.compile(
    r'/crm/offline/(?:lost|message_post|call_kw/(?:crm\.lead[/.](?:web_save(?:_multi)?|web_unlink|action_(?:un)?archive)'
    r'|mail\.activity[/.]action_feedback)|call_button/crm\.lead[/.]action_(?:set_won_rainbowman|restore))',
)
_EVIDENCE_ROUTES = {
    _LEAD_READ,
    CRM_PIPELINE_READ,
    '/crm/offline/call_kw/crm.lead/write',
    '/mail/message/post',
    '/mail/store',
    '/web/dataset/call_button',
    '/web/dataset/call_kw',
    '/web/dataset/call_kw/crm.lead/read_progress_bar',
    '/web/dataset/call_kw/crm.lead/web_save',
    '/web/dataset/call_kw/crm.lead/write',
    '/web/dataset/call_kw/res.partner/web_save',
    '/web/dataset/call_kw/res.partner/write',
    '/web/dataset/resequence',
    '/web/session/get_session_info',
    '/web/webclient/version_info',
}
_BASELINE_WRITE = re.compile(
    r'/web/dataset/call_(?:kw|button)/(?:crm\.lead|crm\.lead\.lost|mail\.activity)[/.]'
    r'(?:create|write|unlink|web_save(?:_multi)?|web_unlink|web_resequence|action_\w+)',
)
_EVIDENCE_METHODS = {'GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'CONNECT', 'OPTIONS', 'TRACE', 'PATCH'}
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
    method: str | None = None
    lead_id: int | None = None
    rpc_id: int | None = None
    result_class: str | None = None
    disposition: str | None = None
    span_id: str | None = None
    trace_id: str | None = None
    parent_span_id: str | None = None
    reply: str | None = None


@dataclass(frozen=True)
class _Request:
    route: str
    method: str
    op: str | None = None
    lead_id: int | None = None
    rpc_id: int | None = None
    span_id: str | None = None
    trace_id: str | None = None

    def wire_head(self, raw, request_id, copy):
        if self.trace_id is None:
            return raw
        target = f'{self.route}?{_REQUEST_TAG}={request_id}.{copy}'.encode('ascii')
        return b'POST ' + target + b' HTTP/1.1\r\n' + raw.split(b'\r\n', 1)[1]


@dataclass(frozen=True)
class _Fault:
    route: str
    kind: str
    op: str | None = None
    lead_id: int | None = None

    @property
    def key(self):
        return self.op if self.op is not None else (self.route, self.lead_id)


@dataclass
class _Outcome:
    disposition: str = 'failure'
    status: int | None = None
    rpc_id: int | None = None
    result_class: str | None = None
    reusable: bool = False

    def fields(self):
        return dict(status=self.status, rpc_id=self.rpc_id, result_class=self.result_class)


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
        if not sep or not _TOKEN.fullmatch(name) or not _FIELD_VALUE.fullmatch(value):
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


def _chunk_size(line):
    if not _CHUNK.fullmatch(line):
        message = 'Invalid HTTP chunk size or unsupported extension.'
        raise _FramingError(message)
    return int(line[:-2], 16)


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
        size = _chunk_size(line)
        yield line, b''
        if not size:
            break
        async for part in _body(reader, size):
            yield part
        end = await reader.readexactly(2)
        if end != b'\r\n':
            message = 'Missing HTTP chunk end.'
            raise _FramingError(message)
        yield end, b''
    trailer = await reader.readuntil(b'\r\n')
    if trailer != b'\r\n':
        message = 'HTTP chunk trailers are not supported on the fixture link.'
        raise _FramingError(message)
    yield trailer, b''


class _ClientReader(asyncio.StreamReader):
    """Distinguish an idle keep-alive from a partial next header without inspecting the stream buffer."""

    def __init__(self):
        super().__init__()
        self._received = 0
        self._framed = 0
        self._reading_head = False
        self._intake_pending = True

    def feed_data(self, data):
        self._received += len(data)
        super().feed_data(data)

    @property
    def incomplete(self):
        return self._intake_pending or (self._reading_head and self._received > self._framed)

    async def request_head(self):
        self._reading_head = True
        try:
            head = await _head(self)
        finally:
            self._reading_head = False
        if head is not None:
            self._framed += len(head[0])
            self._intake_pending = True
        return head

    def finish_body(self, size):
        self._framed += size
        self.stop_intake()

    def stop_intake(self):
        self._intake_pending = False


def _json_rpc(body):
    try:
        data = json.loads(body)
    except (ValueError, RecursionError):
        return None
    if (isinstance(data, dict) and data.get('jsonrpc') == '2.0'
            and type(data.get('id')) is int and 0 <= data['id'] < 2**53):
        return data
    return None


def _is_json(headers):
    return [value.split(b';', 1)[0].strip().lower() for value in headers.get(b'content-type', ())] == [b'application/json']


def _read_id(params):
    if params.get('model') == 'crm.lead' and params.get('method') == 'web_read':
        match params.get('args'):
            case [[lead_id]] if type(lead_id) is int and lead_id > 0:
                return lead_id
    return None


def _rpc_request(route, method, body, *, observe=False):
    data = _json_rpc(body)
    if data is None or data.get('method') != 'call' or not isinstance(data.get('params'), dict):
        return _Request(route, method)
    params = data['params']
    if route == _LEAD_READ:
        return _Request(route, method, lead_id=_read_id(params), rpc_id=data['id'])
    offline = params.get('offline')
    key = offline.get('op') if isinstance(offline, dict) else None
    op = key if isinstance(key, str) and _OP.fullmatch(key) else None
    trace = offline.get('trace') if op else None
    span = trace.get('span_id') if isinstance(trace, dict) else None
    span_id = span if isinstance(span, str) and _PARENT_SPAN.fullmatch(span) else None
    trace_id = trace.get('trace_id') if observe and span_id else None
    return _Request(route, method, op=op, rpc_id=data['id'], span_id=span_id,
                    trace_id=trace_id if isinstance(trace_id, str) and _TRACE_ID.fullmatch(trace_id) else None)


def _result_class(body, request):
    data = _json_rpc(body)
    if data is None or data['id'] != request.rpc_id or ('error' in data) == ('result' in data):
        return None
    if 'error' in data:
        return 'error' if isinstance(data['error'], dict) else None
    result = data['result']
    if not isinstance(result, dict) or 'offline_applied' not in result:
        return 'result'
    receipt = result['offline_applied']
    if (isinstance(receipt, dict) and receipt.get('key') == request.op
            and isinstance(receipt.get('res_ids'), dict) and type(receipt.get('withheld')) is bool):
        return 'receipt'
    return None


def _evidence_route(route):
    if route in _EVIDENCE_ROUTES or _ROUTE.fullmatch(route):
        return route
    if route.startswith('/crm/offline/call_'):
        return '/crm/offline/call_other'
    if _BASELINE_WRITE.fullmatch(route):
        return '/web/dataset/call_button' if route.startswith('/web/dataset/call_button/') else '/web/dataset/call_kw'
    return 'other'


def _request_line(start, headers, port):
    method, _, rest = start.partition(b' ')
    target, _, version = rest.partition(b' ')
    if version != b'HTTP/1.1' or not _TOKEN.fullmatch(method) or not _TARGET.fullmatch(target):
        message = 'Expected an HTTP/1.1 origin request.'
        raise _FramingError(message)
    hosts = headers.get(b'host', ())
    authorities = (b'localhost', _LOOPBACK.encode())
    if len(hosts) != 1 or hosts[0].lower() not in (*authorities, *(h + f':{port}'.encode() for h in authorities)):
        message = 'Expected one Host for the fixture link.'
        raise _FramingError(message)
    return method, target


async def _write(writer, data):
    writer.write(data)
    await writer.drain()


def _reset(writer):
    sock = writer.get_extra_info('socket')
    if sock is not None and not writer.is_closing():
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))
        except OSError:
            writer.transport.abort()
            return
    writer.transport.abort()


class _Lane:
    def __init__(self, seed, rtt_ms, loss, bandwidth_kbit):
        self._random = random.Random(seed)
        self._delay = rtt_ms / 2000
        self._rate = bandwidth_kbit * 1000 / 8
        self._loss = loss
        self._next_slot = 0.0
        self.segment_attempts = 0
        self.lost_segments = 0
        self.serialized_bytes = 0
        self.propagated_bytes = 0

    async def arrival(self, size):
        while True:
            duration = size / self._rate if self._rate else 0
            sent = max(monotonic(), self._next_slot) + duration
            self._next_slot = sent
            self.segment_attempts += 1
            self.serialized_bytes += size
            if self._random.random() >= self._loss:
                return sent + self._delay
            self.lost_segments += 1
            if self._loss == 1:
                await asyncio.Future()
            await asyncio.sleep(max(0, sent + 2 * self._delay - monotonic()))


class _Shape:
    def __init__(self, seed, rtt_ms, loss, bandwidth_kbit):
        self._lanes = {direction: _Lane(f'{seed}:{direction}', rtt_ms, loss, bandwidth_kbit)
                       for direction in ('up', 'down')}

    def stats(self):
        return {direction: dict(segment_attempts=lane.segment_attempts, lost_segments=lane.lost_segments,
                                serialized_bytes=lane.serialized_bytes, propagated_bytes=lane.propagated_bytes)
                for direction, lane in self._lanes.items()}

    async def transfer(self, chunks, send, direction):
        queue = asyncio.Queue(maxsize=16)
        lane = self._lanes[direction]

        async def serialize():
            async for data in chunks:
                for offset in range(0, len(data), _SEGMENT):
                    part = data[offset:offset + _SEGMENT]
                    await queue.put((await lane.arrival(len(part)), part))
            await queue.put(None)

        async def propagate():
            while (item := await queue.get()) is not None:
                due, part = item
                await asyncio.sleep(max(0, due - monotonic()))
                await send(part)
                lane.propagated_bytes += len(part)

        tasks = [asyncio.create_task(serialize()), asyncio.create_task(propagate())]
        try:
            await asyncio.gather(*tasks)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


class FixtureProxy:
    """Link one browser fixture to one loopback Odoo server on the caller's event loop."""

    def __init__(self, upstream_port: int, *, listen_port: int = 0, observe_attempts: bool = False):
        self._upstream_port = upstream_port
        self._listen_port = listen_port
        self._observe_attempts = observe_attempts
        self._server = None
        self._cut = False
        self._writers = set()
        self._clients = {}
        self._reply_observers = {}
        self._ids = itertools.count(1)
        self._events = []
        self._evidence_overflow = False
        self._changed = asyncio.Event()
        self._armed = None
        self._holds = {}
        self._paused_replays = {}
        self._unkeyed_post_replies = None
        self._intake_fence = None
        self._shape = None

    @property
    def port(self) -> int:
        if self._server is None:
            message = 'Start the fixture link before reading its port.'
            raise RuntimeError(message)
        return self._server.sockets[0].getsockname()[1]

    @property
    def url(self) -> str:
        return f'http://localhost:{self.port}'

    @property
    def events(self) -> tuple[ProxyEvent, ...]:
        self._check_evidence()
        return tuple(self._events)

    def _check_evidence(self):
        if self._evidence_overflow:
            message = f'Fixture proxy evidence exceeded {_MAX_EVENTS} events; the capture is incomplete.'
            raise RuntimeError(message)

    async def start(self):
        self._check_evidence()
        if self._server is not None:
            message = 'The fixture link is already open.'
            raise RuntimeError(message)

        def protocol():
            return asyncio.StreamReaderProtocol(_ClientReader(), self._accept)

        self._server = await asyncio.get_running_loop().create_server(protocol, _LOOPBACK, self._listen_port)
        if self.port == self._upstream_port:
            await self.close()
            message = 'The fixture link and Odoo must use different ports.'
            raise ValueError(message)
        return self

    async def close(self):
        if (server := self._server) is not None:
            server.close()
            self._abort_links()
            await asyncio.gather(*self._clients, return_exceptions=True)
            await server.wait_closed()
            if self._server is server:
                self._server = None
        self._armed = None
        self._check_evidence()

    async def __aenter__(self):
        return await self.start()

    async def __aexit__(self, *_exc):
        await self.close()

    def arm(self, route: str, op: str, fault: str):
        """Arm the next exact guarded POST for one fault; unrelated requests keep flowing."""
        if fault not in _FAULTS or not _ROUTE.fullmatch(route) or not _OP.fullmatch(op):
            message = 'Choose a guarded route, a fixture operation key and a named fault.'
            raise ValueError(message)
        self._arm(_Fault(route, fault, op=op))

    def arm_read(self, route: str, lead_id: int | None = None, *, reply=False):
        """Hold the next matching CRM read before forwarding or delivery."""
        if not ((route == _LEAD_READ and type(lead_id) is int and lead_id > 0) or
                (route == CRM_PIPELINE_READ and lead_id is None)):
            message = 'Choose the grouped CRM pipeline read or a CRM lead read with a fixture lead id.'
            raise ValueError(message)
        self._arm(_Fault(route, 'hold_reply' if reply else 'hold_before_forward', lead_id=lead_id))

    def _arm(self, fault):
        if self._armed is not None or fault.key in self._holds:
            message = 'A fault is already armed or held for this request.'
            raise RuntimeError(message)
        self._armed = fault
        self._emit('armed', request=fault, detail=fault.kind)

    def disarm(self):
        """Cancel a fault that has not matched a request."""
        if self._armed is not None:
            self._emit('disarmed', request=self._armed, detail=self._armed.kind)
            self._armed = None

    @contextmanager
    def pause_replays(self, keys):
        """Hold incoming requests for selected operation keys without releasing or cancelling requests already held."""
        keys = set(keys)
        if keys & self._paused_replays.keys():
            message = 'A replay pause already covers an operation in this set.'
            raise RuntimeError(message)
        gate = asyncio.Event()
        self._paused_replays.update(dict.fromkeys(keys, gate))
        try:
            yield
        finally:
            for key in keys:
                del self._paused_replays[key]
            gate.set()

    @contextmanager
    def pause_unkeyed_post_replies(self):
        """Delay POST replies except for guarded operations and explicitly armed reads."""
        if self._unkeyed_post_replies is not None:
            message = 'An ordinary POST reply pause is already active.'
            raise RuntimeError(message)
        gate = self._unkeyed_post_replies = asyncio.Event()
        try:
            yield
        finally:
            self._unkeyed_post_replies = None
            gate.set()

    def release(self, op: str):
        self._release(op)

    def release_read(self, route: str, lead_id: int | None = None):
        self._release((route, lead_id))

    def _release(self, key):
        if key not in self._holds:
            message = 'No fixture request is held for that selector.'
            raise RuntimeError(message)
        self._holds[key].set()

    def cut(self, *, observe_forwarded=False):
        """Reset browser sockets and reject new connections until restore."""
        if not self._cut:
            self._cut = True
            self._emit('cut')
            self._abort_links(observe_forwarded=observe_forwarded)

    def restore(self):
        if self._cut:
            self._cut = False
            self._emit('restored')

    def shape(self, *, seed: int, rtt_ms: float = 400, loss: float = 0.01, bandwidth_kbit: int = 256):
        """Shape new transfers with shared bidirectional rate and seeded virtual segment loss."""
        if type(seed) is not int:
            message = 'The fixture link seed must be an integer.'
            raise TypeError(message)
        if not 0 <= loss <= 1 or not 0 <= rtt_ms < float('inf') or not 0 <= bandwidth_kbit < float('inf'):
            message = 'Choose valid fixture link shaping values.'
            raise ValueError(message)
        self._shape = _Shape(seed, rtt_ms, loss, bandwidth_kbit)
        self._emit('shape', detail=f'seed={seed}; rtt_ms={rtt_ms}; loss={loss}; bandwidth_kbit={bandwidth_kbit}; '
                                  f'virtual_segment_bytes={_SEGMENT}')

    def shape_stats(self):
        """Count scheduled segment attempts, losses and bytes per direction for the active profile."""
        return self._shape.stats() if self._shape else {}

    def clear_shape(self):
        stats = self.shape_stats()
        self._shape = None
        self._emit('shape_cleared', detail=json.dumps(stats, sort_keys=True))

    @contextmanager
    def fence_guarded(self):
        """Reset transport copies of the first guarded RPC and hold later RPCs."""
        self._intake_fence = {}
        try:
            yield
        except BaseException:
            self.cut()
            raise
        finally:
            self._intake_fence = None

    async def flap(self, duration: float | None, *, seed: int, started=None):
        """Alternate cuts and restores; an open-ended schedule ends on cancellation."""
        if type(seed) is not int:
            message = 'The fixture link seed must be an integer.'
            raise TypeError(message)
        if duration is not None and not 0 < duration < float('inf'):
            message = 'Choose a finite, positive flap duration.'
            raise ValueError(message)
        self.restore()
        elapsed, cut = 0.0, True
        rng = random.Random(seed)
        self._emit('flap', detail=f'seed={seed}; duration={duration}')
        start = monotonic()
        if started is not None:
            started.set()
        try:
            while True:
                elapsed += rng.uniform(2, 10)
                if duration is not None and elapsed >= duration:
                    await asyncio.sleep(max(0, start + duration - monotonic()))
                    break
                await asyncio.sleep(max(0, start + elapsed - monotonic()))
                if cut:
                    self.cut(observe_forwarded=True)
                else:
                    self.restore()
                cut = not cut
        finally:
            self.restore()

    async def wait_for(self, kind: str, *, op=None, after: int = 0, copy=None, timeout: float = 10,
                       request_id=None, route=None, lead_id=None) -> ProxyEvent:
        """Return the first matching event after the given event index."""
        filters = {name: value for name, value in dict(kind=kind, op=op, copy=copy, request_id=request_id,
                                                      route=route, lead_id=lead_id).items() if value is not None}
        cursor = after
        async with asyncio.timeout(timeout):
            while True:
                self._check_evidence()
                for event in self._events[cursor:]:
                    if all(getattr(event, name) == value for name, value in filters.items()):
                        return event
                cursor = len(self._events)
                await self._changed.wait()

    def _emit(self, kind, request_id=None, request=None, **fields):
        if self._evidence_overflow:
            return
        if len(self._events) == _MAX_EVENTS:
            self._evidence_overflow = True
            self._changed.set()
            return
        if request is not None:
            fields.update(route=_evidence_route(request.route), op=request.op, lead_id=request.lead_id)
            if isinstance(request, _Request):
                method = request.method if request.method in _EVIDENCE_METHODS else 'other'
                fields.update(method=method, span_id=request.span_id)
                if request.trace_id is not None:
                    fields.update(trace_id=request.trace_id, parent_span_id=request.span_id, rpc_id=request.rpc_id)
                    if kind in ('upstream_response_complete', 'browser_delivery'):
                        fields['reply'] = fields.get('result_class') or 'unmatched'
        self._events.append(ProxyEvent(len(self._events) + 1, monotonic(), kind, request_id, **fields))
        self._changed.set()
        self._changed = asyncio.Event()

    def _abort_links(self, *, observe_forwarded=False):
        observers = self._reply_observers if observe_forwarded else {}
        for writer in self._writers - set(observers.values()):
            _reset(writer)
        for task in self._clients.keys() - observers.keys():
            task.cancel()

    def _reclaim_incomplete(self):
        for task, (reader, writer) in self._clients.items():
            if reader.incomplete and not (task.done() or task.cancelling()):
                _reset(writer)
                task.cancel()
                self._emit('connection_reclaimed', detail='incomplete_intake')
                return

    def _accept(self, reader, writer):
        if self._server is None or not self._server.is_serving() or self._evidence_overflow:
            _reset(writer)
            return
        if self._cut or len(self._clients) >= _MAX_CLIENTS:
            _reset(writer)
            self._emit('connection_refused', detail=None if self._cut else 'connection_limit')
            if not self._cut:
                self._reclaim_incomplete()
            return
        self._writers.add(writer)
        task = asyncio.create_task(self._serve_client(reader, writer))
        self._clients[task] = reader, writer
        task.add_done_callback(self._client_done)

    def _client_done(self, task):
        _, writer = self._clients.pop(task)
        self._close_writer(writer)

    async def _serve_client(self, reader, writer):
        try:
            await self._client(reader, writer)
        finally:
            reader.stop_intake()
            writer.close()
            with suppress(OSError):
                await writer.wait_closed()

    def _close_writer(self, writer):
        self._writers.discard(writer)
        writer.close()

    async def _hold(self, request_id, request, fault, copy):
        gate = self._holds[fault.key] = asyncio.Event()
        self._emit('held', request_id, request, copy=copy, detail=fault.kind)
        try:
            await gate.wait()
            self._emit('released', request_id, request, copy=copy, detail=fault.kind)
        finally:
            del self._holds[fault.key]

    async def _transfer(self, chunks, send, direction):
        if self._shape:
            await self._shape.transfer(chunks, send, direction)
        else:
            async for data in chunks:
                await send(data)

    async def _candidate(self, reader, size, method, target, headers):
        armed = self._armed
        route = target.partition(b'?')[0].decode('ascii')
        request = _Request(route, method.decode('ascii'))
        armed_route = armed is not None and target == armed.route.encode()
        inspect_rpc = method == b'POST' and _is_json(headers) and (_GUARDED.fullmatch(route) or armed_route)
        if not inspect_rpc and size != -1:
            if not size:
                reader.finish_body(0)
            return None, request, None
        raw = bytearray()
        decoded = bytearray() if size == -1 else raw
        async for data, payload in _body(reader, size):
            raw.extend(data)
            if len(raw) > _ARMED_LIMIT:
                message = 'The buffered fixture request is too large.'
                raise _FramingError(message)
            if inspect_rpc and size == -1:
                decoded.extend(payload)
        reader.finish_body(len(raw))
        if inspect_rpc:
            observe = self._observe_attempts and target == route.encode('ascii') and _ROUTE.fullmatch(route)
            request = _rpc_request(route, request.method, decoded, observe=observe)
        if (armed_route and self._armed is armed and request.rpc_id is not None and
                (request.op, request.lead_id) == (armed.op, armed.lead_id)):
            self._armed = None
            return raw, request, armed
        return raw, request, None

    async def _client(self, reader, writer):
        while not writer.is_closing():
            request_id = next(self._ids)
            try:
                head = await reader.request_head()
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

    def _record_framing(self, request_id, request, copy, exc):
        detail = str(exc) if isinstance(exc, _FramingError) else 'Incomplete or oversized HTTP framing.'
        self._emit('framing_error', request_id, request, copy=copy, detail=detail)

    def _terminal(self, request_id, request, copy, outcome):
        self._emit('terminal', request_id, request, copy=copy, disposition=outcome.disposition, **outcome.fields())

    async def _request(self, reader, writer, request_id, head):
        raw, start, headers = head
        method, target = _request_line(start, headers, self.port)
        if b'expect' in headers:
            message = 'HTTP Expect is not supported on the fixture link.'
            raise _FramingError(message)
        size = _body_size(headers, 0)
        connection = _connection(headers)
        upgrades = [value.lower() for value in headers.get(b'upgrade', ())]
        websocket = b'upgrade' in connection and upgrades == [b'websocket'] and size == 0 and method == b'GET'
        if (upgrades or b'upgrade' in connection) and not websocket:
            message = 'Unsupported HTTP upgrade.'
            raise _FramingError(message)
        buffered, request, fault = await self._candidate(reader, size, method, target, headers)
        self._emit('received', request_id, request, rpc_id=request.rpc_id)
        if self._intake_fence is not None and _GUARDED.fullmatch(request.route):
            attempt = (request.op, request.rpc_id, request.span_id)
            reset = request.rpc_id is not None and attempt == self._intake_fence.setdefault('first_attempt', attempt)
            await self._reject_intake(raw, size, buffered, request_id, request, reader, writer, reset=reset)
            return False
        mode = fault.kind if fault else None
        if mode == 'drop_before_forward':
            self._emit('dropped', request_id, request, copy=1, detail=mode)
            self._terminal(request_id, request, 1, _Outcome('dropped'))
            _reset(writer)
            return False
        paused = self._paused_replays.get(request.op)
        if paused is not None or mode == 'hold_before_forward':
            try:
                if paused is not None:
                    self._emit('replay_paused', request_id, request, copy=1, rpc_id=request.rpc_id)
                    await paused.wait()
                if mode == 'hold_before_forward':
                    await self._hold(request_id, request, fault, 1)
            except asyncio.CancelledError:
                self._terminal(request_id, request, 1, _Outcome('cancelled'))
                raise
            if paused is not None and (reader.at_eof() or writer.is_closing()):
                self._terminal(request_id, request, 1, _Outcome('browser_disconnected'))
                return False
        wire = (raw, size, buffered, websocket)
        primary = self._exchange(wire, request_id, request, fault, 1, reader, writer)
        if mode == 'duplicate':
            async with asyncio.TaskGroup() as copies:
                first = copies.create_task(primary)
                copies.create_task(self._exchange(wire, request_id, request, fault, 2, None, None))
            reusable = first.result()
        else:
            reusable = await primary
        if not reusable and not writer.is_closing() and not reader.at_eof():
            writer.close()
        return reusable and b'close' not in connection

    @staticmethod
    async def _upload(raw, size, buffered, reader):
        yield raw
        if buffered is not None:
            yield buffered
        elif size:
            remaining = size
            async for data, _ in _body(reader, size):
                remaining -= len(data)
                if not remaining:
                    reader.finish_body(size)
                yield data

    async def _reject_intake(self, raw, size, buffered, request_id, request, reader, writer, *, reset):
        try:
            await self._transfer(self._upload(raw, size, buffered, reader), lambda _: asyncio.sleep(0), 'up')
            self._emit('intake_fenced', request_id, request, copy=1, rpc_id=request.rpc_id,
                       detail='reset' if reset else 'held')
            if not reset:
                await reader.read(1)
        except asyncio.CancelledError:
            self._terminal(request_id, request, 1, _Outcome('cancelled'))
            raise
        self._terminal(request_id, request, 1, _Outcome('dropped'))
        _reset(writer)

    async def _exchange(self, wire, request_id, request, fault, copy, reader, writer):
        raw, size, buffered, websocket = wire
        raw = request.wire_head(raw, request_id, copy)
        outcome = _Outcome()
        upstream = None
        observer = None

        try:
            response, upstream = await asyncio.open_connection(_LOOPBACK, self._upstream_port)
            self._writers.add(upstream)
            await self._transfer(self._upload(raw, size, buffered, reader), lambda data: _write(upstream, data), 'up')
            self._emit('forwarded', request_id, request, copy=copy, rpc_id=request.rpc_id)
            if request.op and fault is None:
                observer = asyncio.current_task()
                self._reply_observers[observer] = upstream
            reusable = await self._reply(response, reader, writer, websocket, request_id, request, fault, copy, outcome)
            if outcome.status == 101 and reusable:
                await self._tunnel(response, upstream, reader, writer)
                return False
            return reusable
        except asyncio.CancelledError:
            if upstream is not None:
                _reset(upstream)
            if outcome.disposition != 'delivered':
                outcome.disposition = 'cancelled'
            raise
        except (_FramingError, asyncio.IncompleteReadError, asyncio.LimitOverrunError) as exc:
            self._record_framing(request_id, request, copy, exc)
        except OSError:
            self._emit('upstream_disconnected', request_id, request, copy=copy)
        finally:
            if observer is not None:
                del self._reply_observers[observer]
            self._terminal(request_id, request, copy, outcome)
            if upstream is not None:
                self._close_writer(upstream)
        if writer is not None:
            _reset(writer)
        return False

    async def _tunnel(self, upstream, server, reader, browser):
        async def chunks(source):
            while data := await source.read(_BLOCK):
                yield data

        tasks = [asyncio.create_task(self._transfer(chunks(upstream), lambda data: _write(browser, data), 'down')),
                 asyncio.create_task(self._transfer(chunks(reader), lambda data: _write(server, data), 'up'))]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def _response(self, response, websocket, request_id, request, copy, outcome):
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
                upgrades = [value.lower() for value in headers.get(b'upgrade', ())]
                if not websocket or b'upgrade' not in _connection(headers) or upgrades != [b'websocket']:
                    message = 'Unsupported HTTP upgrade.'
                    raise _FramingError(message)
                break
            if status >= 200:
                break
            yield raw
        outcome.status = status
        size = 0 if request.method == 'HEAD' or status in (101, 204, 304) else _body_size(headers, None)
        body = bytearray() if status == 200 and request.op and _is_json(headers) else None
        yield raw
        async for data, payload in _body(response, size):
            if body is not None:
                if len(body) + len(payload) > _ARMED_LIMIT:
                    body = None
                else:
                    body.extend(payload)
            yield data
        if body is not None and (result_class := _result_class(body, request)):
            outcome.result_class = result_class
            outcome.rpc_id = request.rpc_id
        connection = _connection(headers)
        outcome.reusable = status == 101 or (size is not None and b'close' not in connection and (
            version == b'HTTP/1.1' or b'keep-alive' in connection
        ))
        self._emit('upstream_response_complete', request_id, request, copy=copy, **outcome.fields())

    async def _reply(self, response, reader, writer, websocket, request_id, request, fault, copy, outcome):
        mode = fault.kind if fault else None
        deliver = writer is not None and mode != 'drop_after_reply'
        chunks = self._response(response, websocket, request_id, request, copy, outcome)

        async def send(data):
            nonlocal deliver
            if not deliver:
                return
            if reader.at_eof() or writer.is_closing():
                deliver = False
            else:
                try:
                    await _write(writer, data)
                except OSError:
                    deliver = False
            if not deliver:
                self._emit('browser_disconnected', request_id, request, copy=copy)

        async def released():
            held = bytearray()
            async for data in chunks:
                held.extend(data)
                if len(held) > _ARMED_LIMIT:
                    message = 'The fixture RPC reply is too large to hold.'
                    raise _FramingError(message)
            await self._hold(request_id, request, fault, copy)
            yield held

        if deliver:
            gate = self._unkeyed_post_replies
            if gate is not None and fault is None and request.method == 'POST' and request.op is None:
                self._emit('unkeyed_reply_paused', request_id, request, copy=copy)
                await gate.wait()
            await self._transfer(released() if mode == 'hold_reply' else chunks, send, 'down')
        else:
            async for _ in chunks:
                pass
        if mode == 'drop_after_reply':
            outcome.disposition = 'dropped'
            self._emit('dropped', request_id, request, copy=copy, status=outcome.status, detail=mode)
            _reset(writer)
        elif deliver:
            outcome.disposition = 'delivered'
            self._emit('browser_delivery', request_id, request, copy=copy, **outcome.fields())
        elif writer is None:
            outcome.disposition = 'withheld'
        return deliver and outcome.reusable
