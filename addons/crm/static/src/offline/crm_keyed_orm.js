import { CRM_OFFLINE_HANDLER, crmOfflineOperations } from "@crm/offline/crm_offline_operations";
import { getCrmOfflineReason } from "@crm/offline/crm_offline_reasons";
import { ConnectionLostError, rpc } from "@web/core/network/rpc";
import { OfflineUnavailableError } from "@web/core/offline/offline_plugin";
import { UPDATE_METHODS } from "@web/core/orm_plugin";

const LEAD_WRITES = new Set([...UPDATE_METHODS, "copy", "name_create", "web_resequence"]);
const SAVE_METHODS = new Set(["web_save", "web_save_multi"]);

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

function unprotectedResult(request, handleResult) {
    const mapped = request.then(
        (result) => handleResult({ applied: true, result }),
        (error) => {
            if (error instanceof ConnectionLostError) {
                // The web error service follows causes before choosing its connection handler.
                return handleResult(refusal("unprotected_write"));
            }
            throw error;
        }
    );
    if (request.abort) {
        mapped.abort = request.abort.bind(request);
    }
    return mapped;
}

function dispatchCrmWrite(
    crmOffline,
    offlinePlugin,
    op,
    { send, list, prepareFormSave },
    handleResult
) {
    const { status, reason, message, degraded, policy } = writeDecision(
        crmOffline,
        offlinePlugin,
        op,
        list
    );
    if (status === "online" && !degraded && send) {
        return unprotectedResult(send(), handleResult);
    }
    if (status !== "protected_write") {
        return Promise.resolve(refusal(reason ?? "change_not_saved", message)).then(handleResult);
    }
    const formSave = prepareFormSave?.(op.params, { degraded });
    if (formSave?.waitForSnapshot) {
        return formSave.waitForSnapshot.then((readFinished) =>
            dispatchCrmWrite(crmOffline, offlinePlugin, op, {
                send,
                list,
                prepareFormSave: (_params, { degraded }) => formSave.prepare(readFinished && !degraded),
            }, handleResult)
        );
    }
    let entry;
    return offlinePlugin
        .submit(CRM_OFFLINE_HANDLER, {
            ...op,
            ...formSave,
            policy,
            allowUnprotected: Boolean(send && !op.dependency && !degraded),
            ...((degraded || op.dependency) && { intake: "offline" }),
            onQueued: (acceptedEntry) => (entry = acceptedEntry),
        })
        .then((answer) => {
            if (answer.ineligible && send && !crmOffline.isDegraded()) {
                if (crmOffline.owner && !crmOffline.ownerActive) {
                    return handleResult(refusal("owner_mismatch"));
                }
                return unprotectedResult(send(), handleResult);
            }
            return handleResult(answer.queued && entry ? { ...answer, entry } : answer);
        });
}

export function getCrmRefusalMessage({ error, safeMessage }) {
    return safeMessage ?? (error instanceof OfflineUnavailableError
        ? error.message
        : getCrmOfflineReason("server_error"));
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
            { send },
            (answer) => {
                if (answer.refused) {
                    throw answer.error;
                }
                return answer.queued ? false : answer.result;
            }
        );
    };
}

export function makeCrmKeyedOrm(
    orm,
    model,
    { crmOffline = model.env?.crmOffline, list = false, prepareFormSave, activityThread } = {}
) {
    function keyedRpc(...rpcArgs) {
        const [url, params] = rpcArgs;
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
            return send();
        }
        return dispatchCrmWrite(
            crmOffline,
            model.offlinePlugin,
            { kind: "call_kw", params },
            {
                send,
                list,
                prepareFormSave: params.method === "web_save" ? prepareFormSave : undefined,
            },
            (answer) => {
                if (answer.refused) {
                    throw answer.error;
                }
                if (!answer.queued) {
                    return answer.result;
                }
                if (!answer.entry) {
                    throw refusal("session_expired").error;
                }
                if (SAVE_METHODS.has(params.method)) {
                    // The inherited save catch does not pass its error to the record's offline save.
                    model._crmQueuedSave = answer.entry;
                    throw new CrmQueuedError(url, answer.entry);
                }
                return params.method === "web_unlink";
            }
        );
    }
    return Object.assign(Object.create(orm), { rpc: keyedRpc });
}
