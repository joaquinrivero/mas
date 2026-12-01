import { expect } from '@open-wc/testing';
import '../../src/swc.js';
import '../../src/editors/merch-card-editor.js';
import { Fragment } from '../../src/aem/fragment.js';
import generateFragmentStore from '../../src/reactivity/source-fragment-store.js';
import { VARIANT_NAMES } from '../../src/editors/variant-picker.js';
import '../../../web-components/src/merch-card.js';
import { getFragmentMapping } from '../../src/utils.js';

describe('merch-card-editor headless family sections', () => {
    const FIELD_NAMES = [
        'cardName',
        'osi',
        'cardTitle',
        'subtitle',
        'size',
        'description',
        'shortDescription',
        'callout',
        'prices',
        'ctas',
    ];

    async function renderEditor(variant) {
        const fragment = new Fragment({
            model: { path: '/conf/mas/settings/dam/cfm/models/card' },
            fields: [{ name: 'variant', values: [variant] }, ...FIELD_NAMES.map((name) => ({ name, values: [] }))],
            tags: [],
            title: '',
            description: '',
        });
        const MerchCardEditor = customElements.get('merch-card-editor');
        const editor = new MerchCardEditor();
        editor.fragmentStore = generateFragmentStore(fragment);
        document.body.append(editor);
        await editor.updateComplete;
        editor.fieldsReady = true;
        await editor.updateComplete;
        return editor;
    }

    const sectionTitles = (editor) =>
        [...editor.querySelectorAll('.editor-section[data-section]')].map((s) => s.dataset.section);
    const labelOf = (editor, id) => editor.querySelector(`sp-field-group#${id} sp-field-label`).textContent.trim();

    afterEach(() => {
        document.querySelectorAll('merch-card-editor').forEach((editor) => editor.remove());
    });

    it('groups Marquee fields under a Marquee section with renamed labels', async () => {
        const editor = await renderEditor(VARIANT_NAMES.MARQUEE);
        const titles = sectionTitles(editor);
        ['Card framework', 'Meta data', 'Marquee', 'Price and Promo'].forEach((t) => expect(titles).to.include(t));
        const group = editor.querySelector('.editor-section[data-section="Marquee"]');
        ['title', 'description', 'ctas'].forEach((id) => expect(group.querySelector(`sp-field-group#${id}`)).to.exist);
        expect(labelOf(editor, 'title')).to.equal('Marquee title');
        expect(labelOf(editor, 'description')).to.equal('Marquee description');
        expect(labelOf(editor, 'ctas')).to.equal('Marquee CTA');
    });

    it('groups FAQ answers under a FAQs section without a Callout section', async () => {
        const editor = await renderEditor(VARIANT_NAMES.FAQ);
        const titles = sectionTitles(editor);
        expect(titles).to.include('FAQs');
        expect(titles).to.not.include('Callout text');
        const group = editor.querySelector('.editor-section[data-section="FAQs"]');
        ['description', 'shortDescription', 'callout'].forEach(
            (id) => expect(group.querySelector(`sp-field-group#${id}`)).to.exist,
        );
    });

    it('groups Banner/Blade fields under a Sticky bar section', async () => {
        const editor = await renderEditor(VARIANT_NAMES.BANNER_BLADE);
        expect(sectionTitles(editor)).to.include('Sticky bar');
        expect(editor.querySelector('.editor-section[data-section="Sticky bar"] sp-field-group#ctas')).to.exist;
    });

    it('keeps generic sections and labels for headless', async () => {
        const editor = await renderEditor(VARIANT_NAMES.HEADLESS);
        const titles = sectionTitles(editor);
        ['Marquee', 'FAQs', 'Sticky bar'].forEach((t) => expect(titles).to.not.include(t));
        expect(labelOf(editor, 'title')).to.equal('Card title');
        expect(labelOf(editor, 'ctas')).to.equal('Primary CTA');
    });

    it('renders each field id once', async () => {
        for (const variant of [VARIANT_NAMES.MARQUEE, VARIANT_NAMES.FAQ, VARIANT_NAMES.BANNER_BLADE, VARIANT_NAMES.HEADLESS]) {
            const editor = await renderEditor(variant);
            ['title', 'description', 'shortDescription', 'ctas', 'callout'].forEach((id) =>
                expect(editor.querySelectorAll(`sp-field-group#${id}`).length, `${variant} ${id}`).to.be.at.most(1),
            );
        }
    });

    it('does not change marquee slots', () => {
        const mapping = getFragmentMapping(VARIANT_NAMES.MARQUEE);
        expect(mapping.title.slot).to.equal('heading-xs');
        expect(mapping.description.slot).to.equal('body-xs');
        expect(mapping.ctas.slot).to.equal('footer');
    });
});
