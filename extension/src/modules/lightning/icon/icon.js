// Stand-in for <lightning-icon>: simple line icons drawn for Org Narrator (not the SLDS icon set).
// Colour follows --slds-c-icon-color-foreground-default, like the real component.
import { LightningElement, api } from 'lwc';

const P = (d) => `<path d="${d}"/>`;
const C = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`;

const ICONS = {
    chevrondown: P('M6 9l6 6 6-6'),
    chevronup: P('M18 15l-6-6-6 6'),
    chevronright: P('M9 6l6 6-6 6'),
    close: P('M6 6l12 12M18 6L6 18'),
    search: C(11, 11, 7) + P('M20 20l-3.5-3.5'),
    download: P('M12 4v11M7 10l5 5 5-5M5 20h14'),
    refresh: P('M20 11a8 8 0 1 0-2.3 5.7') + P('M20 4v7h-7'),
    settings: C(12, 12, 3) + P('M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1'),
    warning: P('M12 3L2 20h20L12 3z') + P('M12 10v4M12 17h.01'),
    error: C(12, 12, 9) + P('M12 7v6M12 16.5h.01'),
    success: C(12, 12, 9) + P('M8 12.5l3 3 5-6'),
    ban: C(12, 12, 9) + P('M5.6 5.6l12.8 12.8'),
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/>' + P('M8 11V7a4 4 0 0 1 8 0v4'),
    play: P('M7 4l13 8-13 8V4z'),
    filter: P('M3 5h18l-7 8v6l-4 2v-8L3 5z'),
    description: P('M6 2h9l5 5v15H6z') + P('M14 2v6h6M9 13h8M9 17h8'),
    knowledge_base: P('M4 4h6a3 3 0 0 1 2 1 3 3 0 0 1 2-1h6v15h-6a2 2 0 0 0-2 2 2 2 0 0 0-2-2H4z') + P('M12 5v16'),
    einstein: P('M12 3l2 5.5 5.5 1.5-5.5 2-2 5.5-2-5.5-5.5-2 5.5-1.5z') + P('M19 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z'),
    apex: P('M8 6l-6 6 6 6M16 6l6 6-6 6'),
    flow: '<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="15" width="6" height="6" rx="1"/>' + P('M6 9v4a2 2 0 0 0 2 2h7'),
    rules: P('M10 6h10M10 12h10M10 18h10') + P('M3.5 6l1.5 1.5 2.5-3M3.5 12l1.5 1.5 2.5-3M3.5 18l1.5 1.5 2.5-3'),
    expand: P('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'),
    contract: P('M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5')
};

export default class Icon extends LightningElement {
    @api iconName;
    @api size;
    @api alternativeText;
    @api title;
    @api variant;

    get boxClass() {
        return `box ${this.size || ''}`;
    }

    renderedCallback() {
        const box = this.template.querySelector('span');
        const name = String(this.iconName || '').split(':')[1] || '';
        const svg = `<svg viewBox="0 0 24 24" aria-hidden="${this.alternativeText ? 'false' : 'true'}" role="img">${
            this.alternativeText ? `<title>${String(this.alternativeText).replace(/[<&]/g, '')}</title>` : ''}${ICONS[name] || ''}</svg>`;
        if (box && box.dataset.drawn !== svg) {
            box.innerHTML = svg;
            box.dataset.drawn = svg;
        }
    }
}
