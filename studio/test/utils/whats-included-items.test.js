import { expect } from '@esm-bundle/chai';
import {
    convertForTemplate,
    fromList,
    fromPro,
    getWhatsIncludedCapabilities,
    serializeForTemplate,
    toList,
    toPro,
    whatsIncludedFieldVisibility,
} from '../../src/utils/whats-included-items.js';

const PRO_HTML =
    '<p class="whats-included-label">See what\'s included:</p>' +
    '<div class="section"><h4><sp-icon-star class="sp-icon"></sp-icon-star>70+ PDF tools</h4>' +
    '<ul><li>Get all the PDF tools</li><li>Edit text</li></ul></div>' +
    '<div class="section"><h4><sp-icon-brush class="sp-icon"></sp-icon-brush>AI Assistant</h4></div>';

const PLANS_HTML = toList({
    title: 'Included',
    items: [
        { type: 'icon', icon: 'sp-icon-star', text: 'Fast', link: '', bullets: [] },
        { type: 'icon', icon: 'sp-icon-brush', text: 'Smart', link: '', bullets: [] },
        { type: 'logo', icon: 'https://example.com/a.svg', text: 'App A', link: 'https://example.com/a', bullets: [] },
    ],
});

describe('whats-included capabilities', () => {
    it('declares capabilities for every supported template, bizpro included', () => {
        ['plans', 'plans-v2', 'product', 'fries', 'headless', 'mini-compare-chart', 'pro', 'bizpro'].forEach((variant) => {
            expect(getWhatsIncludedCapabilities(variant), variant).to.not.equal(null);
        });
    });

    it('shows only the fields a template supports', () => {
        expect(whatsIncludedFieldVisibility('pro')).to.include({
            bullets: true,
            applications: false,
            whatsIncludedLabel: true,
        });
        expect(whatsIncludedFieldVisibility('mini-compare-chart')).to.include({
            whatsIncluded: false,
            whatsIncludedIconPicker: true,
            whatsIncludedLabel: false,
        });
        expect(whatsIncludedFieldVisibility('plans')).to.include({
            bullets: true,
            applications: true,
            whatsIncludedLabel: true,
        });
        expect(whatsIncludedFieldVisibility('catalog')).to.equal(null);
    });
});

describe('whats-included round trips', () => {
    it('list markup survives fromList -> toList byte-identically', () => {
        expect(toList(fromList(PLANS_HTML, 'plans'))).to.equal(PLANS_HTML);
    });

    it('pro markup survives fromPro -> toPro byte-identically', () => {
        expect(toPro(fromPro(PRO_HTML))).to.equal(PRO_HTML);
    });

    it('returns hand-authored original markup when nothing changed', () => {
        const shared = fromPro(PRO_HTML);
        const original = { format: 'pro', html: `${PRO_HTML} `, shared };
        expect(serializeForTemplate(shared, 'pro', { original })).to.equal(original.html);
    });
});

describe('whats-included template switch', () => {
    it('list to pro keeps every item as a section', () => {
        const shared = convertForTemplate(fromList(PLANS_HTML, 'plans'), 'pro');
        const html = toPro(shared);
        expect(html.match(/<div class="section">/g)).to.have.lengthOf(3);
        expect(html).to.include('sp-icon-star');
        expect(html).to.include('App A');
    });

    it('pro to list turns rows into extra plain items and keeps the title', () => {
        const shared = convertForTemplate(fromPro(PRO_HTML), 'plans');
        expect(shared.title).to.equal("See what's included:");
        expect(shared.items.map((entry) => entry.text)).to.deep.equal([
            '70+ PDF tools',
            'Get all the PDF tools',
            'Edit text',
            'AI Assistant',
        ]);
    });

    it('mini compare chart rich text becomes a single Pro title paragraph', () => {
        const shared = { title: '', items: [{ type: 'logo', icon: 'https://example.com/i.svg', text: '<p>Acrobat</p>', link: '', bullets: [] }] };
        const html = toPro(convertForTemplate(shared, 'pro', 'list'));
        expect(fromPro(html).items[0].text).to.equal('Acrobat');
    });

    it('escapes plain list text and unwraps Pro markup across formats', () => {
        const plain = { title: '', items: [{ type: 'icon', icon: 'sp-icon-star', text: 'a < b', link: '', bullets: [] }] };
        expect(convertForTemplate(plain, 'pro', 'list').items[0].text).to.equal('a &lt; b');
        const pro = { title: '', items: [{ type: 'icon', icon: 'sp-icon-star', text: 'R&amp;D', link: '', bullets: [] }] };
        expect(convertForTemplate(pro, 'plans', 'pro').items[0].text).to.equal('<p>R&amp;D</p>');
    });

    it('clears the title where unsupported', () => {
        expect(convertForTemplate(fromPro(PRO_HTML), 'mini-compare-chart').title).to.equal('');
    });

    it('switching away and back restores the original', () => {
        const original = { format: 'pro', html: PRO_HTML, shared: fromPro(PRO_HTML) };
        const toPlans = convertForTemplate(original.shared, 'plans');
        expect(serializeForTemplate(toPlans, 'plans', { original })).to.not.equal(PRO_HTML);
        const back = convertForTemplate(original.shared, 'pro');
        expect(serializeForTemplate(back, 'pro', { original })).to.equal(PRO_HTML);
    });

    it('restores logo links after list -> pro -> list', () => {
        const original = { format: 'list', html: PLANS_HTML, shared: fromList(PLANS_HTML, 'plans') };
        const back = convertForTemplate(original.shared, 'product');
        expect(serializeForTemplate(back, 'product', { original })).to.equal(PLANS_HTML);
        expect(PLANS_HTML).to.include('https://example.com/a');
    });
});
