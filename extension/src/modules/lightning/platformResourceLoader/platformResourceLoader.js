// Stand-in for lightning/platformResourceLoader: app.html loads the engine (ApexNarrator.js) itself.
export function loadScript() {
    return window.ApexNarrator ? Promise.resolve() : Promise.reject(new Error('The Org Narrator engine did not load.'));
}

export function loadStyle() {
    return Promise.resolve();
}
