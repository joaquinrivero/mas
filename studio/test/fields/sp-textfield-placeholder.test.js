import { expect } from '@esm-bundle/chai';
import '../../src/swc.js';

const VALUE = 'rgb(41, 41, 41)';

describe('sp-textfield placeholder color', () => {
    let theme;

    const mount = async (tag = 'sp-textfield', attrs = {}) => {
        theme = document.createElement('sp-theme');
        theme.setAttribute('system', 'spectrum-two');
        theme.setAttribute('color', 'light');
        theme.setAttribute('scale', 'medium');
        const field = document.createElement(tag);
        field.setAttribute('placeholder', 'Enter text');
        Object.entries(attrs).forEach(([name, value]) => field.setAttribute(name, value));
        theme.append(field);
        document.body.append(theme);
        await field.updateComplete;
        return field;
    };

    const input = (field) => field.shadowRoot.querySelector('input.input');
    const placeholderColor = (field) => getComputedStyle(input(field), '::placeholder').color;

    afterEach(() => theme?.remove());

    it('renders the placeholder in gray 600', async () => {
        const field = await mount();
        const probe = document.createElement('span');
        probe.style.color = 'var(--spectrum-gray-600)';
        theme.append(probe);
        const gray600 = getComputedStyle(probe).color;
        expect(gray600).to.not.equal(VALUE);
        expect(placeholderColor(field)).to.equal(gray600);
    });

    it('keeps the typed value color', async () => {
        const field = await mount();
        field.value = 'typed';
        await field.updateComplete;
        expect(getComputedStyle(input(field)).color).to.equal(VALUE);
    });

    ['focused', 'invalid', 'disabled'].forEach((state) => {
        it(`does not override the ${state} state`, async () => {
            const field = await mount('sp-textfield', { [state]: '' });
            const withSheet = placeholderColor(field);
            const sheets = field.shadowRoot.adoptedStyleSheets;
            field.shadowRoot.adoptedStyleSheets = sheets.slice(0, -1);
            expect(placeholderColor(field)).to.equal(withSheet);
        });
    });

    it('does not apply to subclasses such as sp-search', async () => {
        const hasPlaceholderRule = (field) =>
            field.shadowRoot.adoptedStyleSheets.some((sheet) =>
                [...sheet.cssRules].some((rule) => rule.cssText.includes('--spectrum-gray-600')),
            );
        const textfield = await mount();
        expect(hasPlaceholderRule(textfield)).to.be.true;
        const search = await mount('sp-search');
        expect(hasPlaceholderRule(search)).to.be.false;
    });
});
