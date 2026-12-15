// Stand-in for lightning/navigation: CurrentPageReference gives the page's ?c__... parameters,
// like a Lightning tab URL does.
export class CurrentPageReference {
    constructor(dataCallback) {
        this.dataCallback = dataCallback;
    }

    connect() {
        const state = {};
        for (const [k, v] of new URLSearchParams(window.location.search)) {
            if (k.startsWith('c__')) state[k] = v;
        }
        this.dataCallback({ type: 'standard__navItemPage', attributes: { apiName: 'Org_Narrator' }, state });
    }

    update() {}

    disconnect() {}
}
