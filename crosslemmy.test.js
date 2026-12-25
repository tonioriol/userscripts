import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { beforeEach, expect, it, vi } from 'vitest';

const source = fs.readFileSync(new URL('./crosslemmy.user.js', import.meta.url), 'utf8');
const button = () => window.document.getElementById('lemmy-cross-subscribe-btn');
let window;

beforeEach(() => {
    ({ window } = new JSDOM('<body></body>', { url: 'https://lemmy.world/c/first', runScripts: 'outside-only' }));
    window.console.log = () => {};
    window.open = vi.fn();
    window.eval(source);
});

it('subscribes to the community shown after in-page navigation', () => {
    window.history.pushState({}, '', '/c/second@beehaw.org');
    button().click();
    expect(window.open).toHaveBeenCalledWith('https://lemmy.ml/c/second@beehaw.org', '_blank');
});

it('removes the button when leaving a community', async () => {
    window.history.pushState({}, '', '/post/1');
    window.document.body.append('new page');
    await vi.waitFor(() => expect(Boolean(button())).toBe(false), { timeout: 2000 });
});
