import {
    Component,
    effect as observe,
    markRaw,
    markup,
    onWillDestroy,
    signal,
    status,
    t,
    useEffect,
    useProps,
} from "@odoo/owl";
import { location } from "@web/core/browser/browser";
import { router } from "@web/core/browser/router";
import { makeContext } from "@web/core/context";
import { ConnectionLostError, rpcBus } from "@web/core/network/rpc";
import { getRPCDiskReference, isRetiredRPCRead, readCachedRPC } from "@web/core/network/rpc_cache";
import { CRM_OFFLINE_SCOPE, getReadKey } from "@web/core/offline/offline_scope";
import { user } from "@web/core/user";
import { session } from "@web/session";
import { shallowEqual } from "@web/core/utils/arrays";
import { deepEqual } from "@web/core/utils/objects";
import { patch } from "@web/core/utils/patch";
import { WebClient } from "@web/webclient/webclient";
import { crmOfflineReasons, formatSavedPipelineLabel } from "./crm_offline_reasons";

const PIPELINE_XML_ID = "crm.crm_lead_action_pipeline";
export const PIPELINE_VIEWS_URL = "/web/dataset/call_kw/crm.lead/get_views";
const PIPELINE_PATHS = new Set(["/odoo/crm", CRM_OFFLINE_SCOPE]);
const VIEW_TYPES = new Set(["kanban", "list"]);
const INLINE_REASONS = new Set(["missing_history", "history_gap"]);
const ONLINE_REASONS = new Set(["held_read", "lead_unavailable"]);
const HELPER_REASONS = [
    "missing_pipeline",
    "missing_lead",
    ...INLINE_REASONS,
    "held_read",
    "pipeline_access_denied",
    "unsaved_page",
    "lead_unavailable",
];

export function isCrmPipelineAction(action, id) {
    return (
        action?.xml_id === PIPELINE_XML_ID && action.id === id && action.res_model === "crm.lead"
    );
}

export async function readSavedCrmPipelineAction(actionId) {
    const context = makeContext([user.context]);
    delete context.params;
    for (const locator of ["crm", actionId, PIPELINE_XML_ID]) {
        const action = await readCachedRPC("/web/action/load", { action_id: locator, context });
        if (isCrmPipelineAction(action, actionId)) {
            return action;
        }
    }
}

export function matchesCrmPipelineReadState(pipeline, readState) {
    const { extent, viewType } = pipeline;
    const expected = readState.extent;
    if (
        !extent ||
        extent.offset !== expected.offset ||
        extent.limit !== expected.limit ||
        !["domain", "groupBy", "orderBy"].every((key) => deepEqual(pipeline[key], readState[key]))
    ) {
        return false;
    }
    if (viewType !== "kanban" || !readState.groupBy.length) {
        return true;
    }
    const columnExtent = ({ value, loadedCount, offset, limit, folded }) => [
        value,
        loadedCount,
        offset,
        limit,
        folded,
    ];
    return Boolean(
        expected.columns &&
            extent.columns &&
            deepEqual(extent.columns.map(columnExtent), expected.columns.map(columnExtent))
    );
}

function savedNavigation(crm, isCurrent, heldToken) {
    const scope = crm.savedPipelineScope();
    return () =>
        isCurrent() &&
        scope === crm.savedPipelineScope() &&
        (crm.canUseSavedData() || (heldToken && crm.canNavigateHeldPipeline(heldToken)));
}

export function sameCompanies(actual, expected) {
    return Array.isArray(actual) && shallowEqual(actual, expected);
}

export function isCrmPipelineViewRequest(url, params, actionId) {
    return (
        url === PIPELINE_VIEWS_URL &&
        params?.model === "crm.lead" &&
        params.method === "get_views" &&
        params.kwargs?.options?.action_id === actionId
    );
}

export function savedCrmPipelineViewReader({
    actionId,
    owner,
    companies,
    isCurrent,
    viewSelection,
}) {
    return async (key, read) => {
        const request = JSON.parse(key);
        const { url, params } = request;
        const { context, options } = params?.kwargs ?? {};
        if (!isCurrent() || !owner) {
            throw new ConnectionLostError(PIPELINE_VIEWS_URL);
        }
        if (
            !isCrmPipelineViewRequest(url, params, actionId) ||
            context?.uid !== owner.uid ||
            !sameCompanies(context.allowed_company_ids, companies) ||
            (Object.hasOwn(options, "mobile") && options.mobile !== true) ||
            (viewSelection && key !== viewSelection.requested && key !== viewSelection.saved)
        ) {
            throw new ConnectionLostError(PIPELINE_VIEWS_URL);
        }
        try {
            return await read(key);
        } catch (error) {
            if (!(error instanceof ConnectionLostError) || !isCurrent()) {
                throw error;
            }
        }
        if (viewSelection) {
            return read(
                key === viewSelection.requested ? viewSelection.saved : viewSelection.requested
            );
        }
        if (options.mobile) {
            delete options.mobile;
        } else {
            const entries = Object.entries(options);
            const debugIndex = entries.findIndex(([name]) => name === "debug");
            entries.splice(debugIndex < 0 ? entries.length : debugIndex, 0, ["mobile", true]);
            params.kwargs.options = Object.fromEntries(entries);
        }
        return read(JSON.stringify(request));
    };
}

export function savedCrmPipelineSearchState(
    { path, actionId, viewType, teamId, search, savedAt },
    readState
) {
    return JSON.stringify({
        crmOfflinePipeline: {
            path,
            actionId,
            viewType,
            teamId,
            search: { key: search.key },
            savedAt,
            readState,
        },
    });
}

async function openSavedCrmPipeline(crm, saved, canNavigate, { readState, savedPageRefusal } = {}) {
    const { actionId, viewType, searchState } = saved;
    const { action } = crm;
    const controller = action.currentController;
    const target =
        !controller?.virtual && isCrmPipelineAction(controller?.action, actionId)
            ? await action.currentAction
            : await readSavedCrmPipelineAction(actionId);
    if (!canNavigate() || !isCrmPipelineAction(target, actionId)) {
        return false;
    }
    let descriptions;
    try {
        descriptions = await crm.loadPipelineViews(
            target,
            savedCrmPipelineViewReader({
                actionId,
                owner: crm.owner,
                companies: [...user.context.allowed_company_ids],
                isCurrent: canNavigate,
            })
        );
    } catch (error) {
        if (!(error instanceof ConnectionLostError)) {
            throw error;
        }
        return false;
    }
    const { [viewType]: view, search: searchView } = descriptions?.views ?? {};
    if (!canNavigate() || !view?.arch || !searchView?.arch || !descriptions.fields) {
        return false;
    }
    const globalState = {
        searchModel: crm.isDegraded()
            ? savedCrmPipelineSearchState(saved, readState)
            : JSON.stringify(searchState),
    };
    const fields = markRaw(descriptions.fields);
    const groupedRead = saved.bootData?.find(({ table }) => table === "web_read_group");
    const savedInitialLimit = saved.groupBy?.length
        ? groupedRead && JSON.parse(groupedRead.key).params.kwargs.unfold_read_default_limit
        : saved.extent.limit;
    const props = {
        viewId: view.id,
        crmPreloadedViewId: view.id,
        crmSavedInitialLimit: savedInitialLimit,
        arch: view.arch,
        fields,
        relatedModels: markRaw(descriptions.relatedModels),
        actionMenus: view.actionMenus ?? {},
        searchViewId: searchView.id,
        searchViewArch: searchView.arch,
        searchViewFields: fields,
        irFilters: searchView.irFilters ?? [],
        ...(readState && { globalState }),
    };
    const scope = crm.savedPipelineScope();
    const finishRecovery = crm.trackSavedPageRecovery(savedPageRefusal);
    await crm.offline.withBootVisit(
        {
            owner: crm.owner,
            companies: user.context.allowed_company_ids,
            actionId,
            viewType,
            isCurrent: canNavigate,
        },
        () =>
            action.doAction(
                {
                    ...target,
                    ...(target.help && { help: markup(target.help) }),
                    mobile_view_mode: viewType,
                    globalState: readState ? undefined : globalState,
                },
                { clearBreadcrumbs: true, noEmptyTransition: true, viewType, props }
            )
    );
    const next = action.currentController;
    const opened =
        next !== controller &&
        isCrmPipelineAction(next?.action, actionId) &&
        next.props.type === viewType &&
        crm.ownerActive &&
        crm.savedPipelineScope() === scope;
    if (opened) {
        finishRecovery();
    }
    return opened;
}

export function previousCrmPipeline(crm, previous) {
    const { action } = crm;
    const active = action.currentController?.action;
    const { config, crmPipelineColumns } = previous?.exportedState?.modelState ?? {};
    if (!config || !isCrmPipelineAction(active, active?.id)) {
        return;
    }
    const { context, domain, groupBy, orderBy, offset, limit } = config;
    const destination = crm.state.pipelines.find(
        (pipeline) =>
            pipeline.actionId === active.id &&
            pipeline.viewType === previous.view.type &&
            pipeline.teamId === (context.default_team_id ?? false)
    );
    return {
        destination,
        readState: {
            domain,
            groupBy,
            orderBy,
            extent: { offset, limit, columns: crmPipelineColumns },
        },
    };
}

export async function readRecoverableCrmPipeline(
    crm,
    destination,
    canNavigate,
    { readState, heldToken, exactChoice } = {}
) {
    const saved = await crm.readSaved("getPipeline", [destination], heldToken);
    if (
        !canNavigate() ||
        !saved?.extent ||
        (exactChoice && pipelineKey(saved) !== pipelineKey(destination)) ||
        (readState && !matchesCrmPipelineReadState(saved, readState))
    ) {
        return;
    }
    if (saved.bootData?.length) {
        const readKey = await getReadKey();
        if (
            !canNavigate() ||
            !(await crm.pipelineDataAvailable(saved.bootData, session.registry_hash, readKey))
        ) {
            return;
        }
    }
    return canNavigate() ? saved : undefined;
}

export async function recoverCrmPipeline(
    crm,
    isCurrent,
    {
        previous,
        choices = crm.state.pipelines,
        heldToken,
        config,
        searchModel,
        exactChoice = false,
        savedPageRefusal = crm.savedPageRefusal,
    } = {}
) {
    const canNavigate = savedNavigation(crm, isCurrent, heldToken);
    const exactFormBack = previous && crm.action.currentController?.view?.type === "form";
    const selections = exactFormBack ? [] : choices.map((destination) => ({ destination }));
    if (previous?.destination) {
        selections.unshift(previous);
    }
    for (const { destination, readState } of selections) {
        if (!canNavigate()) {
            return false;
        }
        const saved = await readRecoverableCrmPipeline(crm, destination, canNavigate, {
            readState,
            heldToken,
            exactChoice,
        });
        if (!saved || !canNavigate()) {
            continue;
        }
        const sameView =
            !readState &&
            saved.actionId === config?.actionId &&
            saved.viewType === config.viewType &&
            searchModel?.getSavedPipelines;
        if (sameView) {
            const result = await searchModel.applySearch(
                crm.isDegraded() ? saved : { ...saved.search, teamId: saved.teamId }
            );
            if (result !== false) {
                return true;
            }
        } else if (
            await openSavedCrmPipeline(crm, saved, canNavigate, { readState, savedPageRefusal })
        ) {
            return true;
        }
    }
    if (canNavigate()) {
        crm.announce("not_saved", { navigation: true });
    }
    return false;
}

patch(WebClient.prototype, {
    async loadRouterState() {
        const crm = this.env.crmOffline;
        if (crm?.isDegraded() && (await restoreCrmPipelineHistory(crm, router.current))) {
            return;
        }
        return super.loadRouterState(...arguments);
    },
});

async function restoreCrmPipelineHistory(crm, state) {
    const { action } = crm;
    const controller = action.currentController;
    const id = controller?.action.id;
    const entry = state.actionStack?.at(-1) ?? state;
    const viewType = entry.view_type ?? state.view_type ?? controller?.action.views?.[0]?.[1];
    if (
        !isCrmPipelineAction(controller?.action, id) ||
        state === controller.state ||
        entry.resId ||
        !["crm", PIPELINE_XML_ID, id].includes(entry.action) ||
        !VIEW_TYPES.has(viewType)
    ) {
        return false;
    }
    const { href } = location;
    const current = () =>
        controller === action.currentController &&
        state === router.current &&
        href === location.href;
    const board = controller.action.controllers[viewType];
    const mixedViewportBack = controller.props.crmBootPipelineBack?.(board?.jsId, state);
    if (mixedViewportBack) {
        await mixedViewportBack;
    } else {
        const previous = previousCrmPipeline(crm, board);
        const choices = crm.state.pipelines.filter(({ actionId }) => actionId === id);
        await recoverCrmPipeline(crm, current, {
            previous,
            choices: [
                ...choices.filter((choice) => choice.viewType === viewType),
                ...choices.filter((choice) => choice.viewType !== viewType),
            ],
        });
    }
    if (current() && controller.state) {
        router.replaceState(controller.state, { replace: true, sync: true });
    }
    return true;
}

function pipelineKey({ path, actionId, viewType, teamId, search, savedAt }) {
    return JSON.stringify([path, actionId, viewType, teamId, search.key, savedAt]);
}

function pipelineChoice(pipeline) {
    const { path, viewType, teamId, search, searchState } = pipeline;
    if (!PIPELINE_PATHS.has(path) || !VIEW_TYPES.has(viewType)) {
        return [];
    }
    const teamName =
        teamId === false
            ? undefined
            : searchState.teamSwitcherState?.teams.find(({ id }) => id === teamId)?.name ||
              search.facets.find(({ isTeamFacet }) => isTeamFacet)?.values[0];
    if (teamId !== false && !teamName) {
        return [];
    }
    return [
        {
            key: pipelineKey(pipeline),
            path,
            label: formatSavedPipelineLabel(viewType, teamName),
        },
    ];
}

export function canPreviewCrmPipeline(crm, token) {
    return (
        !token.checkedScope &&
        !crm.isDegraded() &&
        !crm.requiresNetworkRead() &&
        (!crm.isPhoneOrApp() || (crm.ownerActive && crm.checkedCompanies)) &&
        token.transportLoss === crm.state.transportLoss
    );
}

export function cacheCrmMany2XChoices(crm, offline, collect) {
    if (crm && !crm.isDegraded() && !crm.isPhoneOrApp()) {
        offline.batchMany2XSearch(collect);
    } else {
        collect();
    }
}

const pipelineReadMethods = new Set(["web_search_read", "web_read_group"]);
const pipelineRefreshes = new Map();
const pipelineRefreshRequests = new WeakMap();

rpcBus.addEventListener("RPC:REQUEST", ({ detail: { data, url, settings } }) => {
    const { params } = data;
    if (
        params?.model !== "crm.lead" ||
        !pipelineReadMethods.has(params.method) ||
        Object.hasOwn(settings ?? {}, "cache")
    ) {
        return;
    }
    const { key } = getRPCDiskReference(url, params);
    const refresh = Promise.withResolvers();
    pipelineRefreshes.set(key, refresh);
    pipelineRefreshRequests.set(data, { key, refresh });
});

rpcBus.addEventListener("RPC:RESPONSE", ({ detail }) => {
    const request = pipelineRefreshRequests.get(detail.data);
    if (!request) {
        return;
    }
    const { key, refresh } = request;
    pipelineRefreshRequests.delete(detail.data);
    if (pipelineRefreshes.get(key) === refresh) {
        pipelineRefreshes.delete(key);
    }
    refresh.resolve({ error: detail.error, result: detail.result, savedAt: Date.now() });
});
rpcBus.addEventListener("CLEAR-CACHES", () => pipelineRefreshes.clear());

export function getCrmPipelineRefresh(url, params) {
    const { key } = getRPCDiskReference(url, params);
    return pipelineRefreshes.get(key)?.promise;
}

export function isCrmPipelineReadDenied(error) {
    return (
        error?.exceptionName === "odoo.exceptions.AccessError" ||
        error?.exceptionName === "odoo.exceptions.MissingError"
    );
}

export function crmPipelineReadErrorPolicy(crm, onDiscard, discardAdditional) {
    const protectedRead = crm.isPhoneOrApp() || crm.isDegraded();
    if (protectedRead || discardAdditional) {
        return {
            discard: (error) =>
                (protectedRead && isCrmPipelineReadDenied(error)) || discardAdditional?.(error),
            onDiscard,
        };
    }
}

export function isCrmReadRetired(crm, token) {
    return crm.generation !== token.generation || (crm.owner && !crm.isLoadCurrent(token));
}

export function handleCrmPipelineRefreshError(crm, token, error) {
    if (isCrmReadRetired(crm, token)) {
        return true;
    }
    if (!token.held() && !crm.isDegraded()) {
        return false;
    }
    if (crm.isLoadCurrent(token) && !(error instanceof ConnectionLostError)) {
        crm.announce("held_read");
    }
    return true;
}

export function useCrmReadPresentation(crm) {
    let retirePrevious;
    onWillDestroy(() => retirePrevious?.());
    return (read, token, { onRelease, onLateRead, canWaitForNetwork }) => {
        retirePrevious?.();
        const { promise, resolve, reject } = Promise.withResolvers();
        let released = false;
        let retired = false;
        const release = () => {
            if (!released && !retired) {
                released = true;
                onRelease();
                resolve();
            }
        };
        const retire = () => {
            retired = true;
            resolve();
        };
        retirePrevious = retire;
        const onResponse = ({ detail }) => {
            if (
                detail.error instanceof ConnectionLostError &&
                !isRetiredRPCRead(detail) &&
                !crm.offline.isKeyedRpc(detail)
            ) {
                release();
            }
        };
        rpcBus.addEventListener("RPC:RESPONSE", onResponse);
        const stopState = observe(() => {
            if (
                crm.isDegraded() ||
                (crm.checkingPipelineScope && !canWaitForNetwork?.()) ||
                token.transportLoss !== crm.state.transportLoss
            ) {
                release();
            }
        });
        token.completion = read
            .then(() => {
                if (released && !retired && crm.isLoadCurrent(token)) {
                    onLateRead?.();
                }
                resolve();
            })
            .catch((error) => {
                if (retired || isCrmReadRetired(crm, token)) {
                    resolve();
                } else if (!released) {
                    reject(error);
                } else if (crm.isLoadCurrent(token) && !(error instanceof ConnectionLostError)) {
                    crm.announce("held_read");
                }
            })
            .finally(() => {
                if (retirePrevious === retire) {
                    retirePrevious = undefined;
                }
            });
        return promise.finally(() => {
            rpcBus.removeEventListener("RPC:RESPONSE", onResponse);
            stopState();
        });
    };
}

export class CrmOfflineHelper extends Component {
    static template = "crm.OfflineHelper";

    props = useProps({
        reason: t.or(HELPER_REASONS.map((reason) => t.literal(reason))).optional(),
        token: t.object(),
        onBack: t.function().optional(),
        held: t.boolean().optional(),
    });

    backLabel = crmOfflineReasons.back;
    savedChoices = signal(null);

    setup() {
        useEffect(() => {
            const { token } = this.props;
            if (this.canUseAlternatives(token)) {
                void this.refreshChoices(token);
            }
        });
    }

    async refreshChoices(token) {
        const { crmOffline: crm } = this.env;
        const scope = crm.savedPipelineScope();
        const request = (this.choiceRequest = {});
        const pipelines = await crm.readSaved("listPipelineChoices", [], token);
        const isCurrent = () =>
            this.choiceRequest === request &&
            crm.savedPipelineScope() === scope &&
            this.canUseAlternatives(token);
        if (isCurrent()) {
            this.savedChoices.set({
                token,
                scope,
                alternatives: (pipelines ?? []).flatMap(pipelineChoice),
            });
            return { pipelines, isCurrent };
        }
    }

    get isTerminal() {
        return this.props.reason === "pipeline_access_denied";
    }

    isCurrent(token) {
        const crm = this.env.crmOffline;
        return (
            token &&
            status(this) !== "destroyed" &&
            token === this.props.token &&
            (this.props.held
                ? crm.canNavigateHeldPipeline(token)
                : crm?.isLoadCurrent(token) &&
                  (crm.isDegraded() || ONLINE_REASONS.has(this.props.reason)))
        );
    }

    get message() {
        const { reason, token, held } = this.props;
        const canExplainDenial = this.isTerminal && this.env.crmOffline.isCurrent(token.generation);
        return reason &&
            (canExplainDenial || this.isCurrent(token) || (held && reason === "held_read"))
            ? crmOfflineReasons[reason]
            : "";
    }

    canUseAlternatives(token) {
        return Boolean(
            !this.isTerminal &&
                this.message &&
                !INLINE_REASONS.has(this.props.reason) &&
                this.isCurrent(token) &&
                (this.props.held || this.env.crmOffline.canUseSavedData())
        );
    }

    get alternatives() {
        const { token } = this.props;
        const choices = this.savedChoices();
        return this.canUseAlternatives(token) &&
            choices?.token === token &&
            choices.scope === this.env.crmOffline.savedPipelineScope()
            ? choices.alternatives
            : [];
    }

    get canGoBack() {
        return (
            !this.isTerminal &&
            this.isCurrent(this.props.token) &&
            (this.props.onBack ||
                (VIEW_TYPES.has(this.env.config?.viewType) &&
                    !INLINE_REASONS.has(this.props.reason)))
        );
    }

    goBack() {
        if (!this.canGoBack) {
            return;
        }
        if (this.props.onBack) {
            return this.props.onBack();
        }
        const { crmOffline: crm, config } = this.env;
        const active = crm.action.currentController?.action;
        const otherView = config.viewType === "kanban" ? "list" : "kanban";
        const previous = previousCrmPipeline(crm, active?.controllers?.[otherView]);
        return this.recoverPipeline({ previous });
    }

    async openAlternative(alternative) {
        if (!this.alternatives.includes(alternative)) {
            return;
        }
        const { savedPageRefusal } = this.env.crmOffline;
        const choices = await this.refreshChoices(this.props.token);
        if (!choices?.isCurrent()) {
            return;
        }
        const choice = choices.pipelines?.find(
            (pipeline) => pipelineKey(pipeline) === alternative.key
        );
        if (!choice) {
            return this.env.crmOffline.announce("not_saved", { navigation: true });
        }
        return this.recoverPipeline(
            { choices: [choice], exactChoice: true, savedPageRefusal },
            choices.isCurrent
        );
    }

    recoverPipeline(options, isCurrent) {
        const { crmOffline: crm, searchModel, config } = this.env;
        const { token, held } = this.props;
        return recoverCrmPipeline(crm, isCurrent ?? (() => this.isCurrent(token)), {
            ...options,
            config,
            searchModel,
            heldToken: held ? token : undefined,
        });
    }
}
