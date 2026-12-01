import { normalizeVariantName, VARIANT_NAMES } from '../editors/variant-picker.js';
import { deepEquals } from '../utils.js';
import { parseProWhatsIncluded, serializeProWhatsIncluded } from './pro-whats-included.js';

/**
 * The editor's "What's included" works on one shared shape for every template:
 * `{ title, items: [{ type: 'icon' | 'logo', icon, text, link, bullets: [] }] }`.
 *
 * - List format (`<merch-whats-included>`): `contentBullets` rows are `icon` items,
 *   `content` (application) rows are `logo` items.
 * - Pro format (titled sections): each section is an `icon` item, its rows are `bullets`.
 */

const LIST = 'list';
const PRO = 'pro';

const LIST_CAPABILITIES = { iconItems: true, logoItems: true, bullets: false, title: true, group: 'whatsIncluded' };

/**
 * What each template supports in "What's included". `group` is the editor field group that renders it.
 * Biz Pro resolves to Pro through normalizeVariantName.
 */
export const WHATS_INCLUDED_CAPABILITIES = {
    [VARIANT_NAMES.PLANS]: LIST_CAPABILITIES,
    [VARIANT_NAMES.PLANS_V2]: LIST_CAPABILITIES,
    [VARIANT_NAMES.PRODUCT]: LIST_CAPABILITIES,
    [VARIANT_NAMES.FRIES]: LIST_CAPABILITIES,
    [VARIANT_NAMES.HEADLESS]: LIST_CAPABILITIES,
    [VARIANT_NAMES.MINI_COMPARE_CHART]: {
        iconItems: false,
        logoItems: true,
        bullets: false,
        title: false,
        group: 'whatsIncludedIconPicker',
    },
    [VARIANT_NAMES.PRO]: { iconItems: true, logoItems: false, bullets: true, title: true, group: 'whatsIncluded' },
};

/**
 * @param {string} variant
 * @returns {object | null} the capability entry, or null when the template has none
 */
export function getWhatsIncludedCapabilities(variant) {
    return WHATS_INCLUDED_CAPABILITIES[normalizeVariantName(variant)] ?? null;
}

/**
 * @param {string} variant
 * @returns {'list' | 'pro' | null} the storage format of the template, null without capabilities
 */
export function whatsIncludedFormat(variant) {
    if (!getWhatsIncludedCapabilities(variant)) return null;
    return normalizeVariantName(variant) === VARIANT_NAMES.PRO ? PRO : LIST;
}

/**
 * @param {string} variant
 * @returns {object | null} which editor fields the template shows, null when it declares no capabilities
 */
export function whatsIncludedFieldVisibility(variant) {
    const capabilities = getWhatsIncludedCapabilities(variant);
    if (!capabilities) return null;
    return {
        whatsIncluded: capabilities.group === 'whatsIncluded',
        whatsIncludedIconPicker: capabilities.group === 'whatsIncludedIconPicker',
        whatsIncludedLabel: capabilities.title,
        bullets: capabilities.iconItems,
        applications: capabilities.logoItems,
    };
}

/**
 * Reads one `<merch-mnemonic-list>` into `{ icon, alt, link }`.
 * Mini compare chart keeps its description as a `<p>`-wrapped rich alt.
 */
export function getWhatsIncludedProps(el, isMiniChart, fallback = true) {
    const descParent = el.querySelector('[slot="description"]');
    const desc = descParent?.querySelector(':scope > span') ?? descParent ?? undefined;
    const descHtml = desc?.innerHTML?.trim() ?? '';
    const altWrapped = descHtml ? `<p>${descHtml}</p>` : '';
    const textAlt = desc?.textContent?.trim() ?? '';
    const altForVariant = isMiniChart ? altWrapped : textAlt;

    const iconEl = el.querySelector('merch-icon');
    if (iconEl) {
        const icon = iconEl.getAttribute('src') || '';
        const linkEl = el.querySelector('[slot="icon"] a');
        const link = linkEl?.getAttribute('href') || '';
        return { icon, alt: altForVariant, link };
    }
    const spIcon = el.querySelector('.sp-icon');
    if (spIcon && fallback) {
        const icon = spIcon.tagName.toLowerCase();
        return { icon, alt: altForVariant, link: '' };
    }
    const linkEl = el.querySelector('[slot="icon"] a');
    const link = linkEl?.getAttribute('href') || '';
    return { icon: '', alt: altForVariant, link };
}

const item = (type, { icon, alt, link }, bullets = []) => ({ type, icon, text: alt, link, bullets });

/**
 * Reads stored `<merch-whats-included>` markup into the shared shape.
 * @param {string} html
 * @param {string} variant
 */
export function fromList(html, variant) {
    const isMiniChart = variant === VARIANT_NAMES.MINI_COMPARE_CHART;
    const element = new DOMParser().parseFromString(html || '', 'text/html').querySelector('merch-whats-included');
    const title = element?.querySelector('[slot="heading"]')?.textContent || '';
    const items = [];

    element?.querySelectorAll('[slot="contentBullets"] merch-mnemonic-list').forEach((listEl) => {
        const props = getWhatsIncludedProps(listEl, isMiniChart, false);
        if (props.icon) {
            items.push(item('icon', props));
            return;
        }
        const icon = listEl.querySelector('.sp-icon')?.tagName.toLowerCase() || '';
        const desc = listEl.querySelector('[slot="description"] > span');
        const text = listEl.querySelector('[slot="description"]')?.textContent || '';
        let alt;
        if (desc?.innerHTML == text) {
            alt = text;
        } else {
            alt = desc?.innerHTML ? `<p>${desc.innerHTML}</p>` : '';
        }
        items.push(item('icon', { icon, alt, link: '' }));
    });

    element?.querySelectorAll('[slot="content"] merch-mnemonic-list').forEach((listEl) => {
        items.push(item('logo', getWhatsIncludedProps(listEl, isMiniChart)));
    });

    return { title, items };
}

const splitProAlt = (alt) => {
    const doc = new DOMParser().parseFromString(alt || '', 'text/html');
    const paragraphs = Array.from(doc.querySelectorAll('p'));
    if (!paragraphs.length) return { text: doc.body.innerHTML.trim(), bullets: [] };
    return { text: paragraphs[0].innerHTML, bullets: paragraphs.slice(1).map((p) => p.innerHTML) };
};

const proAlt = ({ text, bullets }) => `<p>${text}</p>${bullets.map((row) => `<p>${row}</p>`).join('')}`;

const fromProBullets = (label, bullets) => ({
    title: label,
    items: bullets.map(({ icon, alt }) => {
        const { text, bullets: rows } = splitProAlt(alt);
        return { type: 'icon', icon, text, link: '', bullets: rows };
    }),
});

/**
 * Reads stored Pro section markup into the shared shape.
 * @param {string} html
 */
export function fromPro(html) {
    const { label, bullets } = parseProWhatsIncluded(html);
    return fromProBullets(label, bullets);
}

/**
 * Projects the shared shape onto the editor's `{ label, values, bullets }` model.
 * @param {{ title: string, items: object[] }} shared
 * @param {'list' | 'pro'} format
 */
export function toLegacyModel(shared, format) {
    const { title, items } = shared;
    if (format === PRO) {
        const bullets = items.map((entry) => ({ icon: entry.icon, alt: proAlt(entry), link: '' }));
        return { label: title, values: [], bullets };
    }
    const legacy = (entry) => ({ icon: entry.icon, alt: entry.text, link: entry.link });
    return {
        label: title,
        values: items.filter((entry) => entry.type === 'logo').map(legacy),
        bullets: items.filter((entry) => entry.type === 'icon').map(legacy),
    };
}

/**
 * Builds the shared shape from the editor's `{ label, values, bullets }` model.
 * @param {{ label: string, values: object[], bullets: object[] }} model
 * @param {'list' | 'pro'} format
 */
export function fromLegacyModel({ label, values, bullets }, format) {
    if (format === PRO) return fromProBullets(label, bullets ?? []);
    return {
        title: label,
        items: [...(bullets ?? []).map((entry) => item('icon', entry)), ...(values ?? []).map((entry) => item('logo', entry))],
    };
}

const rowIsEmpty = (value) => {
    const icon = String(value?.icon ?? '').trim();
    const link = String(value?.link ?? '').trim();
    if (icon || link) return false;

    let alt = value?.alt;
    if (alt == null || alt === '') return true;
    alt = String(alt).trim();
    if (!alt) return true;
    if (!alt.startsWith('<p>')) return false;

    const doc = new DOMParser().parseFromString(alt, 'text/html');
    const p = doc.querySelector('p');
    const t = p?.textContent.replace(/ /g, ' ').trim();
    if (t) return false;
    return !p?.querySelector('.icon-button');
};

/** Builds one `<merch-mnemonic-list>` row. */
export function createMnemonicList(value, isBullet) {
    let merchIcon;
    const list = document.createElement('merch-mnemonic-list');
    const iconSlot = document.createElement('div');
    iconSlot.setAttribute('slot', 'icon');
    if (value.icon?.startsWith('sp-icon-')) {
        const icon = document.createElement(value.icon);
        icon.setAttribute('class', 'sp-icon');
        iconSlot.append(icon);
    } else if (value.icon) {
        merchIcon = document.createElement('merch-icon');
        merchIcon.setAttribute('size', isBullet ? 'xs' : 's');
        merchIcon.setAttribute('src', value.icon);
        merchIcon.setAttribute('alt', value.alt || '');
        if (value.link) {
            const anchor = document.createElement('a');
            anchor.setAttribute('href', value.link);
            anchor.append(merchIcon);
            iconSlot.append(anchor);
        } else {
            iconSlot.append(merchIcon);
        }
    }
    const descriptionEl = document.createElement('p');
    descriptionEl.setAttribute('slot', 'description');
    const text = value.alt || '';
    const span = document.createElement('span');
    if (text.startsWith('<p>')) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(text, 'text/html');
        span.innerHTML = doc.querySelector('p').innerHTML;
        if (merchIcon) merchIcon.setAttribute('alt', doc.querySelector('p').textContent || '');
    } else {
        span.textContent = text;
    }
    descriptionEl.append(span);
    list.append(iconSlot);
    list.append(descriptionEl);
    return list;
}

/** Builds the `<merch-whats-included>` element, or undefined when there is nothing to store. */
export function createIncludedElement(label, values, bullets, dividerAttr) {
    const valueItems = (values ?? []).filter((v) => !rowIsEmpty(v));
    const bulletItems = (bullets ?? []).filter((v) => !rowIsEmpty(v));
    if (!label && !valueItems.length && !bulletItems.length) return undefined;

    const element = document.createElement('merch-whats-included');
    const d = dividerAttr == null ? '' : String(dividerAttr).trim();
    if (d && d.toLowerCase() !== 'default') {
        element.setAttribute('whats-included-divider-color', d);
    }
    const heading = document.createElement('div');
    heading.setAttribute('slot', 'heading');
    heading.textContent = label || '';
    element.append(heading);
    const contentBullets = document.createElement('div');
    contentBullets.setAttribute('slot', 'contentBullets');
    element.append(contentBullets);
    if (bulletItems.length) element.setAttribute('has-bullets', 'true');
    bulletItems.forEach((value) => {
        contentBullets.append(createMnemonicList(value, true));
    });
    const content = document.createElement('div');
    content.setAttribute('slot', 'content');
    element.append(content);
    valueItems.forEach((value) => {
        content.append(createMnemonicList(value));
    });

    return element;
}

/**
 * Serializes the shared shape to `<merch-whats-included>` markup.
 * @returns {string} the markup, or '' when empty
 */
export function toList(shared, { divider } = {}) {
    const { label, values, bullets } = toLegacyModel(shared, LIST);
    return createIncludedElement(label, values, bullets, divider)?.outerHTML || '';
}

/**
 * Serializes the shared shape to Pro section markup.
 * @param {{ richLabel?: boolean }} options
 */
export function toPro(shared, { richLabel = false } = {}) {
    const { label, bullets } = toLegacyModel(shared, PRO);
    return serializeProWhatsIncluded(bullets, label, richLabel);
}

const escapeHtml = (text) => {
    const el = document.createElement('div');
    el.textContent = text;
    return el.innerHTML;
};

/** List text is plain, or a `<p>`-wrapped rich alt; Pro text is the inner HTML. */
const listTextToPro = (text) => {
    if (!text.startsWith('<p>')) return escapeHtml(text);
    return new DOMParser().parseFromString(text, 'text/html').querySelector('p').innerHTML;
};

const proTextToList = (text) => {
    const plain = new DOMParser().parseFromString(text, 'text/html').body.textContent;
    return plain === text ? text : `<p>${text}</p>`;
};

/**
 * Adapts the shared items to what the target template supports. A type the
 * template can't hold becomes its other type, bullet rows it can't hold become
 * plain items right after their parent, and an item is only dropped when the
 * template supports neither type. Returns a new object; the input is untouched.
 */
export function convertForTemplate(shared, variant, fromFormat) {
    const capabilities = getWhatsIncludedCapabilities(variant);
    if (!capabilities) return shared;
    const toFormat = whatsIncludedFormat(variant);
    if (fromFormat && fromFormat !== toFormat) {
        const translate = toFormat === PRO ? listTextToPro : proTextToList;
        shared = {
            ...shared,
            items: shared.items.map((entry) => ({
                ...entry,
                text: translate(entry.text),
                bullets: entry.bullets.map(translate),
            })),
        };
    }
    const supports = { icon: capabilities.iconItems, logo: capabilities.logoItems };
    if (!supports.icon && !supports.logo) return { title: '', items: [] };
    const fallbackType = supports.icon ? 'icon' : 'logo';
    const items = [];
    for (const entry of shared.items) {
        const type = supports[entry.type] ? entry.type : fallbackType;
        items.push({ ...entry, type, bullets: capabilities.bullets ? entry.bullets : [] });
        if (capabilities.bullets) continue;
        for (const row of entry.bullets) {
            items.push({ type, icon: '', text: row, link: '', bullets: [] });
        }
    }
    return { title: capabilities.title ? shared.title : '', items };
}

/**
 * Serializes for the template's storage format. When the shared items are
 * unchanged from the session's original, the original markup is returned so
 * hand-authored content stays byte-identical.
 * @param {{ divider?: string, richLabel?: boolean, original?: { format: string, html: string, shared: object } }} options
 */
export function serializeForTemplate(shared, variant, { divider, richLabel, original } = {}) {
    const format = whatsIncludedFormat(variant);
    if (original && original.format === format && deepEquals(shared, original.shared)) return original.html;
    return format === PRO ? toPro(shared, { richLabel }) : toList(shared, { divider });
}
