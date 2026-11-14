export const blockLabels = { heading: 'Heading', paragraph: 'Paragraph', image: 'Image', button: 'Button', divider: 'Divider', spacer: 'Spacer', columns2: 'Two columns', columns3: 'Three columns', social: 'Social link', logo: 'Logo', footer: 'Footer', unsubscribe: 'Unsubscribe', contact: 'Contact information' };
export type BlockType = keyof typeof blockLabels;
export type Style = {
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
export type Block = {
    id: string;
    type: BlockType;
    text: string;
    url: string;
    alt: string;
    style: Style;
    columns?: Block[][];
};
export type Document = {
    schemaVersion: 1;
    width: number;
    background: string;
    fallbacks: Record<string, string>;
    blocks: Block[];
};
export const tokens = ['first_name', 'last_name', 'company', 'email', 'workspace_name'];
export const baseStyle: Style = { font: 'Arial', fontSize: 16, fontWeight: 400, align: 'left', color: '#243047', background: '#ffffff', padding: 20, margin: 0, border: 0, borderColor: '#e2e8f0', gap: 12 };
export function newBlock(type: BlockType): Block { const id = crypto.randomUUID(); const copy: Partial<Record<BlockType, string>> = { heading: 'Your next great story', paragraph: 'Hello {{first_name}},\nShare something useful with your audience.', button: 'Explore more', footer: 'You received this because you subscribed to {{workspace_name}}.', unsubscribe: 'Unsubscribe', contact: '{{workspace_name}} · Add your postal address', social: 'Follow our updates', logo: 'Your logo', image: 'Describe this image' }; return { id, type, text: copy[type] || '', url: ['button', 'social'].includes(type) ? 'https://example.com' : '', alt: type === 'logo' ? 'Your company logo' : '', style: { ...baseStyle, ...(type === 'heading' ? { fontSize: 32, fontWeight: 700 } : {}), ...(['footer', 'unsubscribe', 'contact'].includes(type) ? { fontSize: 12, color: '#64748b' } : {}) }, ...(['columns2', 'columns3'].includes(type) ? { columns: Array.from({ length: type === 'columns2' ? 2 : 3 }, () => [newBlock('paragraph')]) } : {}) }; }
export function updateBlocks(blocks: Block[], id: string, fn: (b: Block) => Block | null): Block[] { return blocks.flatMap(b => { if (b.id === id) {
    const result = fn(b);
    return result ? [result] : [];
} return [{ ...b, ...(b.columns ? { columns: b.columns.map(c => updateBlocks(c, id, fn)) } : {}) }]; }); }
export function findBlock(blocks: Block[], id: string): Block | undefined { for (const b of blocks) {
    if (b.id === id)
        return b;
    for (const column of b.columns || []) {
        const result = findBlock(column, id);
        if (result)
            return result;
    }
} }
export function cloneBlock(b: Block): Block { return { ...structuredClone(b), id: crypto.randomUUID(), ...(b.columns ? { columns: b.columns.map(c => c.map(cloneBlock)) } : {}) }; }
export const emptyDocument: Document = { schemaVersion: 1, width: 600, background: '#f1f5f9', fallbacks: { first_name: 'there', last_name: '', company: 'your team', email: '', workspace_name: 'Our team' }, blocks: [] };
