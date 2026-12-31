import { htmlEditorVersions } from "@html_editor/html_migrations/html_migrations_utils";
import {
    Component,
    htmlEscape,
    proxy,
    signal,
    status,
    t,
    useEffect,
    usePlugin,
    useProps,
} from "@odoo/owl";
import { Dialog } from "@web/core/dialog/dialog";
import { OfflinePlugin } from "@web/core/offline/offline_plugin";
import { useLayoutEffect } from "@web/owl2/utils";
import { getCrmRefusalMessage, submitCrmOperation } from "./crm_keyed_orm";
import { buildCrmLostOperation } from "./crm_offline_operations";
import { getCrmOfflineReason } from "./crm_offline_reasons";
import { isolateCrmModalBackground } from "./crm_offline_review";

function closingNote(feedback) {
    if (!feedback) {
        return false;
    }
    const version = htmlEditorVersions().at(-1);
    const versionAttribute = version ? ` data-oe-version="${htmlEscape(version)}"` : "";
    // Match HtmlField's saved DIV containers and the editor's spacing for typed text.
    return String(htmlEscape(feedback))
        .replaceAll("\u00a0", "&nbsp;")
        .split(/\r\n?|\n/)
        .map((line, index) => {
            const content = line.replace(/ +/g, (spaces, start) => {
                const end = start + spaces.length;
                if (spaces.length === 1 && start > 0 && end < line.length) {
                    return spaces;
                }
                return Array.from(spaces, (_, i) =>
                    i % 2 === 0 || (i === spaces.length - 1 && end === line.length) ? "&nbsp;" : " "
                ).join("");
            });
            return `<div${index === 0 ? versionAttribute : ""}>${content || "<br>"}</div>`;
        })
        .join("");
}

class CrmLostDialog extends Dialog {
    static template = "crm.LostDialog";
    isPending = useProps.static("isPending", t.function());

    dismiss() {
        if (!this.isPending()) {
            return super.dismiss();
        }
    }
}

export class CrmLostOfflineDialog extends Component {
    static template = "crm.LostOfflineDialog";
    static components = { CrmLostDialog };

    props = useProps({ leadId: t.number(), context: t.object(), close: t.function() });
    state = proxy({ reasonId: "", feedback: "", pending: false, error: "" });
    isPending = () => this.state.pending;
    modalRef = signal.ref();
    offlinePlugin = usePlugin(OfflinePlugin);
    crmOffline = this.env.crmOffline;
    generation = this.crmOffline.generation;

    setup() {
        const { dialogData } = this.env;
        let releaseBackground;
        dialogData.close = (params) => {
            releaseBackground?.();
            this.modalRef()?.removeAttribute("aria-modal");
            return this.props.close(params);
        };
        useLayoutEffect(
            (modal) => {
                if (modal) {
                    const title = modal.querySelector(".modal-title");
                    title.id = `crm_lost_offline_title_${dialogData.id}`;
                    modal.setAttribute("aria-labelledby", title.id);
                    modal.querySelector(
                        ".o_crm_lost_offline_dialog > .modal-body"
                    ).dataset.crmOfflineAction = "recovery";
                    releaseBackground = isolateCrmModalBackground(modal);
                    return releaseBackground;
                }
            },
            () => [this.modalRef()]
        );
        useEffect(() => {
            if (!this.hasAuthority) {
                this.state.reasonId = "";
                this.state.feedback = "";
                this.state.error = "";
                void dialogData.close({ authorityLost: true });
            }
        });
    }

    get hasAuthority() {
        return (
            !this.crmOffline.isLeadRevoked(this.props.leadId) &&
            !this.crmOffline.requiresNetworkRead() &&
            this.crmOffline.isCurrent(this.generation)
        );
    }

    savedReasons() {
        return this.crmOffline.getPrimedList("lostReasons");
    }

    get reasons() {
        return this.savedReasons() ?? [];
    }

    async submit(event) {
        event.preventDefault();
        if (this.state.pending || !this.hasAuthority) {
            return;
        }
        const reasons = this.savedReasons();
        const reason = reasons?.find(({ id }) => String(id) === this.state.reasonId);
        if (!reasons || (this.state.reasonId && !reason)) {
            this.state.error = getCrmOfflineReason("not_saved");
            return;
        }
        const op = buildCrmLostOperation({
            leadIds: [this.props.leadId],
            reasonId: reason?.id,
            feedback: closingNote(this.state.feedback),
            context: this.props.context,
            offline: true,
        });
        this.state.error = "";
        this.state.pending = true;
        try {
            const answer = await submitCrmOperation(this.crmOffline, this.offlinePlugin, op);
            if (status(this) === "destroyed" || !this.hasAuthority) {
                return;
            }
            if (answer.applied || answer.queued) {
                await this.env.dialogData.close({ accepted: true });
            } else {
                this.state.error = getCrmRefusalMessage(answer);
            }
        } finally {
            if (status(this) !== "destroyed") {
                this.state.pending = false;
            }
        }
    }

    cancel() {
        if (!this.state.pending) {
            return this.env.dialogData.close();
        }
    }
}
