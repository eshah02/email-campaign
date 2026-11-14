import { HttpException } from '@nestjs/common';
export const BLOCK_TYPES = ['heading', 'paragraph', 'image', 'button', 'divider', 'spacer', 'columns2', 'columns3', 'social', 'logo', 'footer', 'unsubscribe', 'contact'] as const;
export const TOKENS = ['first_name', 'last_name', 'company', 'email', 'workspace_name'] as const;
export const allowedTokens=()=>[...TOKENS,...(process.env.SENDING_CUSTOM_FIELDS||'').split(',').map(v=>v.trim()).filter(v=>/^[a-z][a-z0-9_]{0,40}$/.test(v)).map(v=>'custom_'+v)];
export type BlockType = typeof BLOCK_TYPES[number];
export type EmailBlock = {
    id: string;
    type: BlockType;
    text: string;
    url: string;
    alt: string;
    style: BlockStyle;
    columns?: EmailBlock[][];
};
export type BlockStyle = {
    font: string;
    fontSize: number;
    fontWeight: number;
    align: string;
    color: string;
    background: string;
    padding: number;
    margin: number;
    border: number;
    borderColor: string;
    gap: number;
};
export type EmailDocument = {
    schemaVersion: 1;
    width: number;
    background: string;
    fallbacks: Record<string, string>;
    blocks: EmailBlock[];
};
export const defaultStyle: BlockStyle = { font: 'Arial', fontSize: 16, fontWeight: 400, align: 'left', color: '#243047', background: '#ffffff', padding: 20, margin: 0, border: 0, borderColor: '#e2e8f0', gap: 12 };
export function invalid(message: string): never { throw new HttpException({ message }, 400); }
export function text(value: unknown, label: string, max = 5000, empty = true): string { if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))
    invalid(`${label} must be ${empty ? '0' : '1'}–${max} characters`); return value as string; }
export function record(value: unknown, label = 'Object'): Record<string, any> { if (!value || typeof value !== 'object' || Array.isArray(value))
    invalid(`Invalid ${label}`); return value as Record<string, any>; }
function keys(value: Record<string, any>, allowed: string[]) { if (Object.keys(value).some(k => !allowed.includes(k)))
    invalid('Unsupported document property'); }
function number(value: unknown, min: number, max: number) { if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    invalid(`Expected number between ${min} and ${max}`); return value; }
function color(v: unknown) { if (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v))
    invalid('Use a six-digit hex color'); return v; }
export function safeUrl(value: unknown, image = false): string { const s = text(value, 'URL', 2000); if (!s)
    return ''; let u: URL; try {
    u = new URL(s);
}
catch {
    invalid('Use an absolute URL');
} if (!['https:', ...(image ? [] : ['http:', 'mailto:'])].includes(u!.protocol) || u!.username || u!.password || /[\s\u0000-\u001f]/.test(s) || /[{}]/.test(s))
    invalid('Unsafe URL: use HTTPS for images or HTTP(S)/mailto for links'); if (image && (!u!.hostname.includes('.') || /^(localhost|127\.|0\.|169\.254\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i.test(u!.hostname)))
    invalid('Image URL must use a public HTTPS hostname'); return s; }
export function validateTokens(s: string) { for (const match of s.matchAll(/{{(.*?)}}/gs)) {
    if (!allowedTokens().includes(match[1].trim()))
        invalid(`Unsupported personalization token: ${match[1]}`);
} if (s.replace(/{{[^{}]*}}/g, '').includes('{{') || s.replace(/{{[^{}]*}}/g, '').includes('}}'))
    invalid('Malformed personalization token'); }
export function validateDocument(raw: unknown): EmailDocument {
    const d = record(raw, 'email document');
    keys(d, ['schemaVersion', 'width', 'background', 'fallbacks', 'blocks']);
    if (d.schemaVersion !== 1)
        invalid('Unsupported email document version');
    const fallbacks = record(d.fallbacks, 'fallbacks');
    keys(fallbacks, allowedTokens());
    const f: Record<string, string> = {};
    for (const key of allowedTokens()) {
        f[key] = text(fallbacks[key] ?? '', `Fallback ${key}`, 200);
        if (/[{}]/.test(f[key]))
            invalid('Fallbacks cannot contain tokens');
    }
    let total = 0;
    const ids = new Set<string>();
    function blocks(raw: unknown, depth = 0): EmailBlock[] {
        if (!Array.isArray(raw) || depth > 2 || raw.length > 100)
            invalid('Email supports at most 100 blocks and 3 nesting levels');
        return raw.map(item => {
            if (++total > 100)
                invalid('Email supports at most 100 blocks');
            const b = record(item, 'block');
            keys(b, ['id', 'type', 'text', 'url', 'alt', 'style', 'columns']);
            if (typeof b.id !== 'string' || !/^[-a-zA-Z0-9_]{1,80}$/.test(b.id) || ids.has(b.id))
                invalid('Block IDs must be unique');
            ids.add(b.id);
            if (!(BLOCK_TYPES as readonly string[]).includes(b.type))
                invalid('Unsupported block');
            const s = record(b.style, 'block style');
            keys(s, Object.keys(defaultStyle));
            if (!['Arial', 'Georgia', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Courier New'].includes(s.font) || !['left', 'center', 'right'].includes(s.align))
                invalid('Unsupported font or alignment');
            const style: BlockStyle = { font: s.font, fontSize: number(s.fontSize, 10, 64), fontWeight: number(s.fontWeight, 100, 900), align: s.align, color: color(s.color), background: color(s.background), padding: number(s.padding, 0, 64), margin: number(s.margin, 0, 64), border: number(s.border, 0, 8), borderColor: color(s.borderColor), gap: number(s.gap, 0, 40) };
            const result: EmailBlock = { id: b.id, type: b.type, text: text(b.text, 'Block text'), url: safeUrl(b.url, ['image', 'logo'].includes(b.type)), alt: text(b.alt, 'Alternative text', 300), style };
            validateTokens(result.text);
            validateTokens(result.alt);
            if (b.type === 'columns2' || b.type === 'columns3') {
                const n = b.type === 'columns2' ? 2 : 3;
                if (!Array.isArray(b.columns) || b.columns.length !== n)
                    invalid(`Layout needs ${n} columns`);
                result.columns = b.columns.map((c: unknown) => blocks(c, depth + 1));
            }
            else if (b.columns !== undefined)
                invalid('Only layouts support columns');
            return result;
        });
    }
    return { schemaVersion: 1, width: number(d.width, 320, 800), background: color(d.background), fallbacks: f, blocks: blocks(d.blocks) };
}
export function escapeHtml(s: string) { return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)); }
export function personalize(s: string, d: EmailDocument, values: Record<string, unknown> = {}) { validateTokens(s); const missing = new Set<string>(); const output = s.replace(/{{\s*([a-z_]+)\s*}}/g, (_, key) => { const v = values[key]; if (typeof v === 'string' && v.trim())
    return v; missing.add(key); return d.fallbacks[key] || ''; }); return { text: output, missing: [...missing] }; }
export function renderEmail(raw: unknown, values: Record<string, unknown> = {}, preheader = '') {
    const d = validateDocument(raw);
    const missing = new Set<string>();
    let unsubscribe = false;
    const plain: string[] = [];
    function resolved(s: string) { const r = personalize(s, d, values); r.missing.forEach(k => missing.add(k)); return r.text; }
    function render(blocks: EmailBlock[]): string {
        return blocks.map(b => {
            const s = b.style;
            const t = resolved(b.text);
            const h = escapeHtml(t).replace(/\n/g, '<br>');
            const css = `font-family:'${s.font}',sans-serif;font-size:${s.fontSize}px;font-weight:${s.fontWeight};text-align:${s.align};color:${s.color};background-color:${s.background};padding:${s.padding}px;border:${s.border}px solid ${s.borderColor};line-height:1.6;`;
            let body = '';
            if (b.columns) {
                body = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>${b.columns.map(c => `<td class="email-column" width="${100 / b.columns!.length}%" valign="top" style="padding:${s.gap / 2}px">${render(c)}</td>`).join('')}</tr></table>`;
            }
            else if (b.type === 'divider') {
                body = '<hr style="border:0;border-top:1px solid ' + s.borderColor + '">';
                plain.push('---');
            }
            else if (b.type === 'spacer') {
                body = `<div style="height:${s.padding}px;line-height:${s.padding}px">&#8203;</div>`;
            }
            else if (b.type === 'image' || b.type === 'logo') {
                body = b.url ? `<img src="${escapeHtml(b.url)}" alt="${escapeHtml(resolved(b.alt))}" width="${b.type === 'logo' ? 140 : d.width - 2 * s.padding}" style="max-width:100%;height:auto;border:0;display:inline-block">` : `<p>${escapeHtml(resolved(b.alt) || 'Add an image')}</p>`;
                plain.push(resolved(b.alt) + (b.url ? ' (' + b.url + ')' : ''));
            }
            else if (b.type === 'button' || b.type === 'social') {
                body = b.url ? `<a href="${escapeHtml(b.url)}" style="color:${s.color};${b.type === 'button' ? `display:inline-block;padding:12px 24px;border-radius:6px;background-color:${s.borderColor};text-decoration:none;` : ''}">${h}</a>` : h;
                plain.push(t + (b.url ? ' (' + b.url + ')' : ''));
            }
            else if (b.type === 'unsubscribe') {
                unsubscribe = true;
                body = `<a href="https://unsubscribe.invalid/" style="color:${s.color}">${h || 'Unsubscribe'}</a>`;
                plain.push(t || 'Unsubscribe', '[Unsubscribe URL will be resolved by the future delivery engine]');
            }
            else {
                body = b.type === 'heading' ? `<h2 style="margin:0;font:inherit">${h}</h2>` : `<p style="margin:0">${h}</p>`;
                plain.push(t);
            }
            return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0"><tr><td style="padding:${s.margin}px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="${css}">${body}</td></tr></table></td></tr></table>`;
        }).join('');
    }
    const body = render(d.blocks);
    const head = escapeHtml(resolved(preheader));
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>@media(max-width:600px){.email-column{display:block!important;width:100%!important}.email-container{width:100%!important}}a{overflow-wrap:anywhere}</style></head><body style="margin:0;background-color:${d.background}"><div style="display:none;max-height:0;overflow:hidden">${head}</div><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center"><table class="email-container" role="presentation" width="${d.width}" cellspacing="0" cellpadding="0" style="width:100%;max-width:${d.width}px;background:#ffffff"><tr><td>${body}</td></tr></table></td></tr></table></body></html>`;
    return { document: d, html, plainText: plain.join('\n\n'), missing: [...missing], unsubscribe };
}
export function makeBlock(type: BlockType, id: string): EmailBlock { const textByType: Partial<Record<BlockType, string>> = { heading: 'Your next great story', paragraph: 'Hello {{first_name}},\nShare something useful with your audience.', button: 'Explore more', footer: 'You received this because you subscribed to {{workspace_name}}.', unsubscribe: 'Unsubscribe', contact: '{{workspace_name}} · Add your postal address', social: 'Follow our updates', logo: 'Your logo', image: 'Describe this image' }; return { id, type, text: textByType[type] || '', url: ['button', 'social'].includes(type) ? 'https://example.com' : '', alt: type === 'logo' ? 'Your company logo' : '', style: { ...defaultStyle, ...(type === 'heading' ? { fontSize: 32, fontWeight: 700 } : {}), ...(type === 'footer' || type === 'unsubscribe' || type === 'contact' ? { fontSize: 12, color: '#64748b' } : {}) }, ...(['columns2', 'columns3'].includes(type) ? { columns: Array.from({ length: type === 'columns2' ? 2 : 3 }, (_, i) => [makeBlock('paragraph', id + '-' + i)]) } : {}) }; }
export function starterDocument(title = 'A little inspiration for your inbox'): EmailDocument { return { schemaVersion: 1, width: 600, background: '#f1f5f9', fallbacks: { first_name: 'there', last_name: '', company: 'your team', email: '', workspace_name: 'Our team' }, blocks: [makeBlock('logo', 'logo'), { ...makeBlock('heading', 'title'), text: title }, makeBlock('paragraph', 'intro'), makeBlock('button', 'cta'), makeBlock('divider', 'divider'), makeBlock('footer', 'footer'), makeBlock('contact', 'contact'), makeBlock('unsubscribe', 'unsubscribe')] }; }
// Original layouts composed from the same validated, editable blocks as customer content.
export function originalLayout(id: string, title: string): EmailDocument {
    const d = starterDocument(title);
    const intro = d.blocks.find(b => b.id === 'intro')!, heading = d.blocks.find(b => b.id === 'title')!, cta = d.blocks.find(b => b.id === 'cta')!;
    const section = (text: string, id: string) => ({ ...makeBlock('paragraph', id), text });
    if (id === 'newsletter') {
        intro.text = 'Hello {{first_name}},\nHere are the ideas and stories we have been thinking about this month.';
        const stories = makeBlock('columns2', 'stories');
        stories.columns = [[{ ...makeBlock('heading', 'story-one'), text: 'An idea to explore', style: { ...heading.style, fontSize: 22 } }, section('A fresh perspective, a useful resource, or a story from our community.', 'story-one-copy')], [{ ...makeBlock('heading', 'story-two'), text: 'Behind the scenes', style: { ...heading.style, fontSize: 22 } }, section('A small look at the people and work behind {{workspace_name}}.', 'story-two-copy')]];
        d.blocks.splice(3, 0, stories);
        cta.text = 'Read the latest';
    }
    else if (id === 'product') {
        d.background = '#e7ebf8';
        heading.style = { ...heading.style, fontSize: 40, color: '#243769' };
        intro.text = 'Hello {{first_name}},\nWe built something to make your next step a little easier. Here is what is new and why it matters.';
        d.blocks.splice(2, 0, { ...makeBlock('image', 'product-hero'), alt: 'Add a clear image of your new product' });
        const benefits = makeBlock('columns3', 'benefits');
        benefits.columns = ['Save time', 'Find your flow', 'Make it yours'].map((copy, i) => [section(copy, 'benefit-' + i)]);
        d.blocks.splice(4, 0, benefits);
        cta.text = 'Explore the release';
        cta.style = { ...cta.style, borderColor: '#dce3fa', color: '#243769' };
    }
    else if (id === 'promotion') {
        d.background = '#ece6dc';
        heading.style = { ...heading.style, font: 'Georgia', fontSize: 44, align: 'center', background: '#f4eee4', color: '#45382a' };
        intro.text = 'Hello {{first_name}},\nA thoughtful offer for our community. Add your offer details, eligibility, and expiry here.';
        intro.style = { ...intro.style, align: 'center', padding: 30 };
        cta.text = 'Discover your offer';
        cta.style = { ...cta.style, align: 'center', borderColor: '#45382a', color: '#ffffff' };
        d.blocks.splice(4, 0, section('Offer terms: replace this with accurate conditions before review.', 'offer-terms'));
    }
    else if (id === 'welcome') {
        d.background = '#e7eee9';
        heading.style = { ...heading.style, fontSize: 38, color: '#294e3c' };
        intro.text = 'Hello {{first_name}},\nYou are part of our community now. We are glad you are here. Let us show you a few good places to begin.';
        d.blocks.splice(3, 0, section('01  Get to know us\n02  Find something useful\n03  Say hello — we would love to hear from you', 'welcome-steps'));
        cta.text = 'Take your first look';
        cta.style = { ...cta.style, color: '#ffffff', borderColor: '#294e3c' };
    }
    else if (id === 'event') {
        d.background = '#26364a';
        heading.style = { ...heading.style, background: '#26364a', color: '#ffffff', fontSize: 42 };
        intro.text = 'Hello {{first_name}},\nJoin us for a conversation with good people and useful ideas.';
        d.blocks.splice(3, 0, { ...section('DATE  Add your event date\nTIME  Include the event timezone\nPLACE  Add your venue or meeting link', 'event-details'), style: { ...intro.style, background: '#f0f4f8', fontWeight: 600, padding: 28 } });
        cta.text = 'Reserve your place';
        cta.style = { ...cta.style, borderColor: '#26364a', color: '#ffffff' };
    }
    else if (id === 'company') {
        d.background = '#f0eae5';
        heading.style = { ...heading.style, font: 'Georgia', fontSize: 36 };
        intro.text = 'Hello {{first_name}},\nA little news from {{workspace_name}}. Here is what we have been working on, what we have learned, and what comes next.';
        d.blocks.splice(3, 0, section('A milestone worth sharing\nAdd a meaningful update and give credit to the people who made it happen.', 'company-milestone'));
        cta.text = 'More from our team';
    }
    else if (id === 'education') {
        d.background = '#edf0e4';
        heading.style = { ...heading.style, font: 'Georgia', fontSize: 38, color: '#364526' };
        intro.text = 'Hello {{first_name}},\nA useful idea does not need to be complicated. Here is one you can put into practice today.';
        d.blocks.splice(3, 0, section('01  Start with a clear question\n02  Try one small change\n03  Reflect on what you learned', 'lesson-steps'));
        cta.text = 'Keep learning';
        cta.style = { ...cta.style, borderColor: '#dce5cc', color: '#364526' };
    }
    else if (id === 'letter') {
        d.width = 560;
        d.background = '#ffffff';
        d.blocks = d.blocks.filter(b => !['logo', 'button', 'divider'].includes(b.type));
        heading.style = { ...heading.style, font: 'Georgia', fontSize: 24, fontWeight: 400 };
        intro.style = { ...intro.style, font: 'Georgia', fontSize: 17 };
        intro.text = 'Hello {{first_name}},\nI wanted to share a quick note with you.\n\nWrite your message here, in your own voice. Keep it clear, warm, and useful.\n\nThank you for being part of {{workspace_name}}.\n\nWith appreciation,\nYour team';
    }
    return d;
}
export const systemTemplates = [['newsletter', 'Newsletter', 'The monthly dispatch', 'Stories, useful links, and a thoughtful update.'], ['product', 'Product announcement', 'Meet what comes next', 'Introduce your newest release with a clear call to action.'], ['promotion', 'Promotional offer', 'Something special, just for you', 'An offer with room for the details that matter.'], ['welcome', 'Welcome email', 'A warm welcome aboard', 'Start a lasting relationship with your new subscribers.'], ['event', 'Event invitation', 'Save your seat', 'Invite your community to an upcoming gathering.'], ['company', 'Company update', 'A note from our team', 'Share milestones and the people behind them.'], ['education', 'Educational content', 'One idea worth sharing', 'Teach your audience something they can use today.'], ['letter', 'Simple letter', 'A personal note', 'A quiet, typography-led message.']].map(([id, category, title, description]) => ({ id: 'system:' + id, name: category, category, description, system: true, document: originalLayout(id, title) }));

export function contactValues(contact:any,workspaceName:string){const values:Record<string,unknown>={first_name:contact?.firstName,last_name:contact?.lastName,company:contact?.company,email:contact?.email,workspace_name:workspaceName};for(const token of allowedTokens().filter(t=>t.startsWith("custom_"))){const value=contact?.customFields?.[token.slice(7)];if(["string","number","boolean"].includes(typeof value))values[token]=String(value);}return values;}
