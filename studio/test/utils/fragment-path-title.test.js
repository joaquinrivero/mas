import { expect } from '@esm-bundle/chai';
import { CARD_MODEL_PATH } from '../../src/constants.js';
import { VARIANTS } from '../../src/editors/variant-picker.js';
import { generateLinkToUse, getFragmentPartsToUse, joinFragmentPathSegments } from '../../src/utils.js';

const labelOf = (value) => VARIANTS.find((variant) => variant.value === value).label;

const createCard = ({ variant = 'plans', customerSegment, marketSegment, product } = {}) => {
    const tags = { customer_segment: customerSegment, market_segment: marketSegment };
    return {
        id: 'fragment-id',
        model: { path: CARD_MODEL_PATH },
        getField: (name) => ({ values: [name === 'variant' ? variant : 'value'] }),
        getTagTitle: (name) => tags[name],
        getCurrentTagTitle: (prefix) => (prefix === 'mas:product_code/' ? product : undefined),
    };
};

describe('fragment path title', () => {
    it('puts the surface first for a plans card', () => {
        const card = createCard({
            customerSegment: 'Individual',
            marketSegment: 'COM',
            product: 'Photoshop',
        });
        const { fragmentParts } = getFragmentPartsToUse(card, 'acom');
        expect(fragmentParts).to.equal(`ACOM / ${labelOf('plans')} / Individual / COM / Photoshop`);
    });

    it('puts the surface first for a mini card', () => {
        const card = createCard({
            variant: 'mini',
            customerSegment: 'Team',
            marketSegment: 'EDU',
            product: 'Creative Cloud',
        });
        const { fragmentParts } = getFragmentPartsToUse(card, 'ccd');
        expect(fragmentParts).to.equal(`CCD / ${labelOf('mini')} / Team / EDU / Creative Cloud`);
    });

    it('never produces the content-type-first colon order', () => {
        const card = createCard({ customerSegment: 'Individual', marketSegment: 'COM' });
        const { fragmentParts } = getFragmentPartsToUse(card, 'acom');
        expect(fragmentParts).to.not.include(':');
        expect(fragmentParts.startsWith(labelOf('plans'))).to.equal(false);
        expect(fragmentParts.split(' / ')[0]).to.equal('ACOM');
    });

    it('omits a missing market segment and keeps the order', () => {
        const card = createCard({ customerSegment: 'Individual', product: 'Photoshop' });
        const { fragmentParts } = getFragmentPartsToUse(card, 'acom');
        expect(fragmentParts).to.equal(`ACOM / ${labelOf('plans')} / Individual / Photoshop`);
    });

    [null, undefined, ''].forEach((surface) => {
        it(`has no leading separator for surface ${JSON.stringify(surface)}`, () => {
            const card = createCard({ customerSegment: 'Individual' });
            const { fragmentParts } = getFragmentPartsToUse(card, surface);
            expect(fragmentParts).to.equal(`${labelOf('plans')} / Individual`);
            expect(fragmentParts).to.not.include('undefined');
        });
    });

    it('joinFragmentPathSegments drops empty and null entries', () => {
        expect(joinFragmentPathSegments(['A', '', null, undefined, '  ', 'B'])).to.equal('A / B');
    });

    it('generateLinkToUse authorPath starts with the surface and has no content-type prefix', () => {
        const card = createCard({ customerSegment: 'Individual', marketSegment: 'COM', product: 'Photoshop' });
        const { fragmentParts } = getFragmentPartsToUse(card, 'acom');
        expect(generateLinkToUse(card, 'acom').authorPath).to.equal(fragmentParts);
    });
});
