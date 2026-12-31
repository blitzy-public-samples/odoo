import { CRM_OFFLINE_HANDLER, crmOfflineOperations } from "@crm/offline/crm_offline_operations";
import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { markup } from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { _t } from "@web/core/l10n/translation";
import { ConnectionLostError, RPCError, rpc } from "@web/core/network/rpc";
import { readCachedRPC, rpcWithReadScope } from "@web/core/network/rpc_cache";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { offlineBusyKey } from "@web/core/offline/offline_scope";
import { UPDATE_METHODS } from "@web/core/orm_plugin";
import { user } from "@web/core/user";
import { deepEqual, shallowEqual } from "@web/core/utils/objects";
import { session } from "@web/session";

const LEAD_WRITES = new Set([...UPDATE_METHODS, "copy", "name_create", "web_resequence"]);
const SAVE_METHODS = new Set(["web_save", "web_save_multi"]);

export function refuseCrmUrgentBeacon(record) {
    const { crmOffline, env, useSendBeaconToSaveUrgently, _urgentSave } = record.model;
    if (!crmOffline || !_urgentSave || !useSendBeaconToSaveUrgently || env.inDialog) {
        return false;
    }
    const { owner } = crmOffline;
    const identity = owner ?? { db: session.db, uid: user.userId };
    const blocked =
        crmOffline.isDegraded() ||
        (owner && !crmOffline.ownerActive) ||
        (identity.db &&
            identity.uid &&
            browser.localStorage.getItem(offlineBusyKey(identity)) !== null);
    return Boolean(
        blocked && (record.isNew || Object.keys(record._getChanges()).some((key) => key !== "id"))
    );
}

export function warnCrmUrgentSave(record) {
    const { model } = record;
    model._closeUrgentSaveNotification?.();
    if (record._checkValidity({ displayNotification: true })) {
        model._closeUrgentSaveNotification = model.notification.add(
            _t(
                "Heads up! Your recent changes cannot be saved automatically while you are offline. Please click the %(uploadIcon)s button now to ensure your work is saved before you exit this tab.",
                { uploadIcon: markup`<i class="oi oi-fw" data-icon="cloud_upload"></i>` }
            ),
            { sticky: true }
        );
    }
    return false;
}

export class CrmQueuedError extends ConnectionLostError {
    constructor(url, entry) {
        super(url);
        this.entry = entry;
    }
}

function refusal(reason, message) {
    return {
        refused: true,
        error: new OfflineUnavailableError(message ?? getCrmOfflineReason(reason)),
    };
}

function writeDecision(crmOffline, offlinePlugin, op, list) {
    const degraded = crmOffline?.isDegraded() ?? offlinePlugin.isOffline();
    if (!list && crmOffline && crmOfflineOperations.matches(op)) {
        return { ...crmOffline.getWriteDecision(op, { degraded }), degraded };
    }
    return degraded
        ? { status: "unavailable", reason: list ? "list_write" : "change_not_saved" }
        : { status: "online" };
}

function unprotectedResult(request, handleResult, onUnprotectedLoss = handleResult) {
    const mapped = request.then(
        (result) => handleResult({ applied: true, result }),
        (error) => {
            if (error instanceof ConnectionLostError) {
                // The web error service follows causes before choosing its connection handler.
                return onUnprotectedLoss(refusal("unprotected_write"));
            }
            throw error;
        }
    );
    if (request.abort) {
        mapped.abort = request.abort.bind(request);
    }
    return mapped;
}

export function handleUnprotectedCrmReply(request, onLoss) {
    return unprotectedResult(
        request,
        (answer) => answer.result,
        ({ error }) => onLoss(error.message)
    );
}

function dispatchCrmWrite(crmOffline, offlinePlugin, op, options, handleResult) {
    const { send, list, prepareFormSave, onPrepared, onUnprotectedLoss } = options;
    const { status, reason, message, degraded, policy } = writeDecision(
        crmOffline,
        offlinePlugin,
        op,
        list
    );
    if (status === "online" && !degraded && send) {
        return unprotectedResult(send(), handleResult, onUnprotectedLoss);
    }
    if (status !== "protected_write") {
        return Promise.resolve(refusal(reason ?? "change_not_saved", message)).then(handleResult);
    }
    const formSave = prepareFormSave?.(op.params, { degraded });
    if (formSave?.waitForSnapshot) {
        return formSave.waitForSnapshot.then((readFinished) =>
            dispatchCrmWrite(
                crmOffline,
                offlinePlugin,
                op,
                {
                    ...options,
                    prepareFormSave: (_params, { degraded }) =>
                        formSave.prepare(readFinished && !degraded),
                },
                handleResult
            )
        );
    }
    const allowUnprotected = Boolean(send && !op.dependency && !degraded);
    const submission = {
        ...op,
        ...formSave,
        policy,
        allowUnprotected,
        ...((degraded || op.dependency) && { intake: "offline" }),
    };
    let entry;
    return offlinePlugin
        .submit(CRM_OFFLINE_HANDLER, {
            ...submission,
            onPrepared,
            onQueued: (acceptedEntry) => {
                entry = acceptedEntry;
                crmOffline.onQueuedEntry?.(acceptedEntry);
            },
        })
        .then((answer) => {
            if (answer.ineligible && allowUnprotected && !crmOffline.isDegraded()) {
                if (crmOffline.owner && !crmOffline.ownerActive) {
                    return handleResult(refusal("owner_mismatch"));
                }
                return unprotectedResult(send(), handleResult, onUnprotectedLoss);
            }
            return handleResult(answer.queued && entry ? { ...answer, entry } : answer);
        });
}

function isDisplayableBusinessRefusal(error, context) {
    const code = context?.offline_refusal?.code;
    return (
        error instanceof RPCError &&
        context?.crm_offline_rejection === "business" &&
        (code === "UserError" || code === "ValidationError") &&
        error.exceptionName === `odoo.exceptions.${code}`
    );
}

export function getCrmRefusalMessage({ error, safeMessage }) {
    const { context, message } = error?.data ?? {};
    if (
        safeMessage != null &&
        isDisplayableBusinessRefusal(error, context) &&
        typeof message === "string" &&
        message.trim()
    ) {
        return message;
    }
    return (
        safeMessage ??
        (error instanceof OfflineUnavailableError
            ? error.message
            : getCrmOfflineReason("server_error"))
    );
}

function crmAdapterRefusal(answer) {
    return answer.safeMessage == null && answer.error instanceof OfflineUnavailableError
        ? answer.error
        : new OfflineUnavailableError(getCrmRefusalMessage(answer));
}

/** A baseline sender is optional for intents with no standalone online request. */
export function submitCrmOperation(crmOffline, offlinePlugin, op, { send } = {}) {
    return dispatchCrmWrite(crmOffline, offlinePlugin, op, { send }, (answer) => answer);
}

export function makeCrmButtonRpc(crmOffline, offlinePlugin) {
    return (...rpcArgs) => {
        const [, params] = rpcArgs;
        const send = () => rpc(...rpcArgs);
        if (params.model !== "crm.lead") {
            return send();
        }
        return dispatchCrmWrite(
            crmOffline,
            offlinePlugin,
            { kind: "call_button", params },
            {
                send,
                onUnprotectedLoss: ({ error }) => ({
                    type: "ir.actions.client",
                    tag: "display_notification",
                    params: { type: "warning", message: error.message },
                }),
            },
            (answer) => {
                if (answer.refused) {
                    throw crmAdapterRefusal(answer);
                }
                return answer.queued
                    ? { type: "ir.actions.act_window_close", infos: { noReload: true } }
                    : answer.result;
            }
        );
    };
}

function trackRecordSaves(model, crmOffline) {
    const intents = new WeakMap();
    const records = new WeakMap();
    const beforeSave = model.hooks.onWillSaveRecord;
    model.hooks.onWillSaveRecord = function (record, changes) {
        if (record.resModel === "crm.lead") {
            const origin = { resId: record.resId };
            records.set(record, origin);
            intents.set(changes, origin);
        }
        return beforeSave.apply(this, arguments);
    };
    return {
        takeIntent(changes) {
            const origin = intents.get(changes);
            intents.delete(changes);
            return origin;
        },
        consume(record) {
            const origin = records.get(record);
            records.delete(record);
            const entry = origin?.entry;
            const owner = crmOffline.owner;
            if (
                !entry?.key ||
                entry.state !== "pending" ||
                !owner ||
                !crmOffline.ownerActive ||
                origin.epoch !== owner.epoch ||
                entry.epoch !== owner.epoch ||
                entry.db !== owner.db ||
                entry.uid !== owner.uid
            ) {
                return;
            }
            if (origin.resId !== record.resId) {
                return;
            }
            const { kind, request, expect } = entry.value;
            const { args, kwargs } = request.params;
            if (
                shallowEqual(args[0], record.resId ? [record.resId] : []) &&
                Boolean(entry.creates) === record.isNew &&
                shallowEqual(
                    kwargs.context.allowed_company_ids,
                    user.context.allowed_company_ids
                ) &&
                kind === origin.intent.kind &&
                deepEqual(request, origin.intent.request) &&
                deepEqual(expect, origin.intent.expect)
            ) {
                return entry;
            }
        },
    };
}

async function readSavedBoardPage(url, params, cache, isCurrent) {
    if (!cache || cache.noCache || !isCurrent()) {
        throw new ConnectionLostError(url);
    }
    const data = await readCachedRPC(url, params, (source) => {
        if (isCurrent()) {
            cache.onSource?.(source);
        }
    });
    if (data === undefined || !isCurrent()) {
        throw new ConnectionLostError(url);
    }
    return data;
}

/**
 * Queued saves raise CrmQueuedError. Queued deletes return true, while archives and unarchives return false.
 */
export function makeCrmKeyedOrm(
    orm,
    model,
    {
        crmOffline = model.env?.crmOffline,
        list = false,
        prepareFormSave,
        activityThread,
        recordSaves = false,
    } = {}
) {
    const recordSave = recordSaves ? trackRecordSaves(model, crmOffline) : undefined;
    function keyedRpc(...rpcArgs) {
        const [url, params, settings] = rpcArgs;
        const readSavedBoard = model.env?.config?.crmSavedBoardRead;
        if (
            readSavedBoard &&
            crmOffline.state.bootOffline &&
            params.model === "crm.lead" &&
            ["web_read_group", "web_search_read"].includes(params.method)
        ) {
            return readSavedBoardPage(url, params, settings?.cache, readSavedBoard);
        }
        const send = () => orm.rpc(...rpcArgs);
        if (
            activityThread?.model === "crm.lead" &&
            params.model === "mail.activity" &&
            params.method === "action_feedback"
        ) {
            let unprotected = false;
            return submitCrmOperation(
                crmOffline,
                model.offlinePlugin,
                { kind: "call_kw", params, activityThread },
                {
                    send: () => {
                        unprotected = true;
                        return send();
                    },
                }
            ).then((answer) => (unprotected ? { ...answer, unprotected } : answer));
        }
        if (params.model !== "crm.lead" || !LEAD_WRITES.has(params.method)) {
            const isCurrentRead = settings?.cache?.isCurrentRead;
            return isCurrentRead
                ? rpcWithReadScope(orm.rpc.bind(orm), url, params, settings, isCurrentRead)
                : send();
        }
        const origin =
            params.method === "web_save" ? recordSave?.takeIntent(params.args[1]) : undefined;
        return dispatchCrmWrite(
            crmOffline,
            model.offlinePlugin,
            { kind: "call_kw", params },
            {
                send,
                list,
                prepareFormSave: params.method === "web_save" ? prepareFormSave : undefined,
                onPrepared: origin
                    ? (intent) => {
                          origin.epoch = crmOffline.owner?.epoch;
                          origin.intent = intent;
                      }
                    : undefined,
            },
            (answer) => {
                if (answer.refused) {
                    throw crmAdapterRefusal(answer);
                }
                if (!answer.queued) {
                    return answer.result;
                }
                if (!answer.entry) {
                    throw refusal("session_expired").error;
                }
                if (SAVE_METHODS.has(params.method)) {
                    if (recordSave) {
                        if (!origin?.intent) {
                            throw refusal("change_not_saved").error;
                        }
                        origin.entry = answer.entry;
                    } else {
                        model._crmQueuedSave = answer.entry;
                    }
                    throw new CrmQueuedError(url, answer.entry);
                }
                return params.method === "web_unlink";
            }
        );
    }
    return Object.assign(Object.create(orm), {
        rpc: keyedRpc,
        ...(recordSave && { consumeQueuedCrmSave: recordSave.consume }),
    });
}
