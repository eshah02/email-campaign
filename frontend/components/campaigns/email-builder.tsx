'use client';
import { useCallback, useRef, useState } from 'react';
import { DragDropProvider, useDraggable, useDroppable } from '@dnd-kit/react';
import { Block, BlockType, Document, Style, blockLabels, cloneBlock, findBlock, newBlock, tokens, updateBlocks } from './document';
import { Icon } from '../ui/primitives';
import { Feedback } from '@dnd-kit/dom';
function PaletteBlock({ type, add, disabled }: {
    type: BlockType;
    add: (type: BlockType) => void;
    disabled: boolean;
}) { const { ref, handleRef, isDragging } = useDraggable({ id: 'palette:' + type, disabled }); return <div ref={ref} className={`block-tile ${isDragging ? 'block-dragging' : ''}`}><button className="block-tile-add" disabled={disabled} onClick={() => add(type)} title={`Add ${blockLabels[type]}`}><span className="block-symbol">{({ heading: 'H', paragraph: '¶', image: '▧', button: '↗', divider: '—', spacer: '↕', columns2: '▥', columns3: '▦', social: '@', logo: '◈', footer: '≡', unsubscribe: '⊖', contact: '⌂' })[type]}</span><span>{blockLabels[type]}</span></button><button className="block-tile-handle" ref={handleRef} disabled={disabled} aria-label={`Drag ${blockLabels[type]}`} title={`Drag ${blockLabels[type]} onto the canvas`}>⠿</button></div>; }
function DropZone({ id, children }: {
    id: string;
    children: React.ReactNode;
}) { const { ref, isDropTarget } = useDroppable({ id }); return <div ref={ref} className={`email-drop-zone ${isDropTarget ? 'drop-active' : ''}`}>{children}</div>; }
function CanvasBlock({ block, selected, onSelect, onChange, disabled }: {
    block: Block;
    selected: string;
    onSelect: (id: string) => void;
    onChange: (action: string, b: Block) => void;
    disabled: boolean;
}) {
    const { ref, handleRef, isDragging } = useDraggable({ id: block.id, disabled });
    const { ref: dropRef, isDropTarget } = useDroppable({ id: block.id, collisionPriority: 10 });
    const attach = useCallback((el: HTMLDivElement | null) => { ref(el); dropRef(el); }, [ref, dropRef]);
    const s = block.style;
    const style: React.CSSProperties = { fontFamily: s.font, fontSize: s.fontSize, fontWeight: s.fontWeight, textAlign: s.align as any, color: s.color, background: s.background, padding: s.padding, margin: s.margin, border: `${s.border}px solid ${s.borderColor}`, lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
    return <div ref={attach} className={`canvas-block ${selected === block.id ? 'block-selected' : ''} ${isDragging ? 'block-dragging' : ''} ${isDropTarget ? 'drop-active' : ''}`} onClick={e => { e.stopPropagation(); onSelect(block.id); }}>
    <div className="block-tools"><button ref={handleRef} disabled={disabled} aria-label={`Move ${blockLabels[block.type]}`} title="Drag to reorder; use Space and arrow keys"><span aria-hidden>⠿</span></button><span>{blockLabels[block.type]}</span><button disabled={disabled} aria-label={`Duplicate ${blockLabels[block.type]}`} onClick={e => { e.stopPropagation(); onChange('duplicate', block); }}>⧉</button><button disabled={disabled} aria-label={`Delete ${blockLabels[block.type]}`} onClick={e => { e.stopPropagation(); onChange('delete', block); }}>×</button></div>
    <div style={style}>{block.columns ? <div className="canvas-columns" style={{ gridTemplateColumns: `repeat(${block.columns.length},minmax(0,1fr))`, gap: s.gap }}>{block.columns.map((column, i) => <DropZone id={`column:${block.id}:${i}`} key={i}>{column.map(child => <CanvasBlock key={child.id} block={child} selected={selected} onSelect={onSelect} onChange={onChange} disabled={disabled}/>)}<button className="column-add" disabled={disabled} onClick={e => { e.stopPropagation(); onChange('column:' + i, block); }}>+ Paragraph</button></DropZone>)}</div> : block.type === 'divider' ? <hr style={{ border: 0, borderTop: `1px solid ${s.borderColor}` }}/> : block.type === 'spacer' ? <div style={{ height: s.padding }}/> : ['image', 'logo'].includes(block.type) ? <div className={`canvas-image ${block.type === 'logo' ? 'canvas-logo' : ''}`}><Icon name="layers"/><span>{block.url ? block.alt || 'Image configured' : block.type === 'logo' ? 'YOUR LOGO' : 'Add an image URL'}</span><small>Remote images appear in the isolated preview</small></div> : block.type === 'button' ? <span className="canvas-cta" style={{ background: s.borderColor, color: s.color }}>{block.text}</span> : block.type === 'unsubscribe' || block.type === 'social' ? <span style={{ textDecoration: 'underline' }}>{block.text}</span> : block.text || <span className="muted">Write something…</span>}</div>
    <button className="sr-only" onClick={() => onSelect(block.id)}>Edit {blockLabels[block.type]}</button>
  </div>;
}
export function EmailBuilder({ document, onChange, disabled, onTemplates, personalizationTokens=tokens }: {
    document: Document;
    onChange: (d: Document) => void;
    disabled: boolean;
    onTemplates: () => void;
    personalizationTokens?: string[];
}) {
    const [selected, setSelected] = useState('');
    const availableTokens=personalizationTokens;
    const [panel, setPanel] = useState('canvas');
    const [device, setDevice] = useState('desktop');
    const [zoom, setZoom] = useState(100);
    const [past, setPast] = useState<Document[]>([]);
    const [future, setFuture] = useState<Document[]>([]);
    const lastHistory = useRef(0);
    const current = findBlock(document.blocks, selected);
    function commit(next: Document, group = false) { const now = Date.now(); if (!group || now - lastHistory.current > 800)
        setPast(p => [...p.slice(-49), structuredClone(document)]); lastHistory.current = now; setFuture([]); onChange(next); }
    function add(type: BlockType, target?: string) { const b = newBlock(type); let blocks = [...document.blocks, b]; if (target?.startsWith('column:')) {
        const [, id, index] = target.split(':');
        blocks = updateBlocks(document.blocks, id, parent => ({ ...parent, columns: parent.columns?.map((c, i) => i === Number(index) ? [...c, b] : c) }));
    }
    else if (target && findBlock(document.blocks, target)) {
        blocks = updateBlocks(document.blocks, target, existing => existing);
        const insert = (items: Block[]): Block[] => items.flatMap(item => [...(item.id === target ? [b] : []), { ...item, ...(item.columns ? { columns: item.columns.map(insert) } : {}) }]);
        blocks = insert(document.blocks);
    } commit({ ...document, blocks }); setSelected(b.id); }
    function action(action: string, b: Block) { if (action.startsWith('column:')) {
        add('paragraph', `column:${b.id}:${action.split(':')[1]}`);
        return;
    } if (action === 'delete') {
        commit({ ...document, blocks: updateBlocks(document.blocks, b.id, () => null) });
        if (selected === b.id)
            setSelected('');
    }
    else {
        const copy = cloneBlock(b);
        const append = (items: Block[]): Block[] => items.flatMap(item => [{ ...item, ...(item.columns ? { columns: item.columns.map(append) } : {}) }, ...(item.id === b.id ? [copy] : [])]);
        commit({ ...document, blocks: append(document.blocks) });
        setSelected(copy.id);
    } }
    function update(partial: Partial<Block>) { if (current)
        commit({ ...document, blocks: updateBlocks(document.blocks, current.id, b => ({ ...b, ...partial })) }, true); }
    function updateStyle(key: keyof Style, value: string | number) { if (current)
        update({ style: { ...current.style, [key]: value } }); }
    const field = (label: string, key: keyof Style, min: number, max: number) => <label>{label}<input type="number" min={min} max={max} value={current?.style[key] ?? 0} onChange={e => updateStyle(key, Number(e.target.value))}/></label>;
    return <div className="email-builder"><div className="builder-toolbar"><div><strong>Email studio</strong><span className="helper-copy">Build something worth opening.</span></div><div className="inline-actions"><button className="icon-button" aria-label="Undo" disabled={disabled || !past.length} onClick={() => { setFuture(f => [document, ...f]); onChange(past.at(-1)!); setPast(p => p.slice(0, -1)); }}>↶</button><button className="icon-button" aria-label="Redo" disabled={disabled || !future.length} onClick={() => { setPast(p => [...p, document]); onChange(future[0]); setFuture(f => f.slice(1)); }}>↷</button><select aria-label="Canvas device" value={device} onChange={e => setDevice(e.target.value)}><option value="desktop">Desktop</option><option value="mobile">Mobile</option></select><select aria-label="Canvas zoom" value={zoom} onChange={e => setZoom(Number(e.target.value))}>{[60, 75, 90, 100].map(v => <option key={v} value={v}>{v}%</option>)}</select></div></div>
    <div className="builder-mobile-tabs" role="tablist" aria-label="Editor panels">{['blocks', 'canvas', 'properties'].map(p => <button role="tab" aria-selected={panel === p} key={p} onClick={() => setPanel(p)}>{p[0].toUpperCase() + p.slice(1)}</button>)}</div>
    <DragDropProvider plugins={defaults => defaults.map(plugin => plugin === Feedback ? Feedback.configure({ feedback: 'clone', dropAnimation: null }) : plugin)} onDragEnd={event => { if (event.canceled || disabled)
        return; const source = String(event.operation.source?.id ?? ''), target = String(event.operation.target?.id ?? ''); if (!source || !target || source === target)
        return; if (source.startsWith('palette:')) {
        add(source.slice(8) as BlockType, target);
        return;
    } const moving = findBlock(document.blocks, source); if (!moving)
        return; const descendant = (b: Block): boolean => b.id === target || !!b.columns?.some(c => c.some(descendant)); const targetParent = target.startsWith('column:') ? target.split(':')[1] : target; const contains = (b: Block): boolean => b.id === targetParent || !!b.columns?.some(c => c.some(contains)); if (descendant(moving) || contains(moving))
        return; let blocks = updateBlocks(document.blocks, source, () => null); if ((target === 'canvas' || target === 'canvas-end')) {
        blocks = [...blocks, moving];
    }
    else if (target.startsWith('column:')) {
        const [, id, index] = target.split(':');
        blocks = updateBlocks(blocks, id, b => ({ ...b, columns: b.columns?.map((c, i) => i === Number(index) ? [...c, moving] : c) }));
    }
    else {
        const before = (items: Block[]): Block[] => items.flatMap(b => [...(b.id === target ? [moving] : []), { ...b, ...(b.columns ? { columns: b.columns.map(before) } : {}) }]);
        blocks = before(blocks);
    } commit({ ...document, blocks }); setSelected(source); }}>
    <div className={`builder-grid panel-${panel}`}><aside className="block-palette"><div className="builder-panel-heading"><h3>Content blocks</h3><p>Drag onto your canvas, or click to add.</p></div><div className="block-grid">{(Object.keys(blockLabels) as BlockType[]).map(type => <PaletteBlock key={type} type={type} disabled={disabled} add={add}/>)}</div><button className="button button-secondary template-shortcut" onClick={onTemplates}><Icon name="layers"/>Explore templates</button><p className="helper-copy">Use the move handle with Space and arrow keys. Every block also has editable properties.</p></aside>
      <main className={`canvas-stage device-${device}`} style={{ background: document.background }}><div className="canvas-size-label">{device === 'mobile' ? '375' : document.width} PX · {zoom}%</div><div className="canvas-scroll"><div className="email-canvas" style={{ width: device === 'mobile' ? 375 : document.width, zoom: zoom / 100 }}><DropZone id="canvas">{document.blocks.map(b => <CanvasBlock key={b.id} block={b} selected={selected} onSelect={id => { setSelected(id); setPanel('properties'); }} onChange={action} disabled={disabled}/>)}<DropZone id="canvas-end"><button className="canvas-add" disabled={disabled} onClick={() => add('paragraph')}><span>+</span>Add a content block</button></DropZone></DropZone></div></div><p className="canvas-note">Design canvas · Use Preview for generated email HTML</p></main>
      <aside className="block-properties"><div className="builder-panel-heading"><h3>{current ? blockLabels[current.type] : 'Email settings'}</h3><p>{current ? 'Fine-tune your selected block.' : 'Select a block to edit its properties.'}</p></div><fieldset disabled={disabled}>
        <label>Content width<input type="number" min={320} max={800} value={document.width} onChange={e => commit({ ...document, width: Number(e.target.value) }, true)}/></label><label>Email background<input type="color" value={document.background} onChange={e => commit({ ...document, background: e.target.value }, true)}/></label>
        {current && <><div className="property-divider"/><label>Block text<textarea aria-label="Block text" rows={5} value={current.text} onChange={e => update({ text: e.target.value })}/></label><label>Insert personalization<select value="" onChange={e => { if (e.target.value)
            update({ text: current.text + ' {{' + e.target.value + '}}' }); }}><option value="">Choose a field…</option>{availableTokens.map(t => <option key={t} value={t}>{'{{' + t + '}}'}</option>)}</select></label>
          {['image', 'logo', 'button', 'social'].includes(current.type) && <><label>{['image', 'logo'].includes(current.type) ? 'HTTPS image URL' : 'Destination URL'}<input value={current.url} onChange={e => update({ url: e.target.value })} placeholder="https://…"/></label>{['image', 'logo'].includes(current.type) && <label>Image alternative text<input value={current.alt} onChange={e => update({ alt: e.target.value })}/></label>}</>}
          <label>Font family<select value={current.style.font} onChange={e => updateStyle('font', e.target.value)}>{['Arial', 'Georgia', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Courier New'].map(font => <option key={font}>{font}</option>)}</select></label><div className="property-pair">{field('Font size', 'fontSize', 10, 64)}<label>Weight<select value={current.style.fontWeight} onChange={e => updateStyle('fontWeight', Number(e.target.value))}>{[400, 500, 600, 700, 800].map(w => <option key={w}>{w}</option>)}</select></label></div><label>Alignment<select value={current.style.align} onChange={e => updateStyle('align', e.target.value)}>{['left', 'center', 'right'].map(a => <option key={a}>{a}</option>)}</select></label><div className="property-pair"><label>Text color<input type="color" value={current.style.color} onChange={e => updateStyle('color', e.target.value)}/></label><label>Background<input type="color" value={current.style.background} onChange={e => updateStyle('background', e.target.value)}/></label></div><div className="property-pair">{field('Padding', 'padding', 0, 64)}{field('Margin', 'margin', 0, 64)}{field('Border', 'border', 0, 8)}{field('Column gap', 'gap', 0, 40)}</div><label>Border / button color<input type="color" value={current.style.borderColor} onChange={e => updateStyle('borderColor', e.target.value)}/></label><div className="inline-actions"><button className="button button-secondary" onClick={() => action('duplicate', current)}>Duplicate</button><button className="button button-quiet danger-action" onClick={() => action('delete', current)}>Delete</button></div></>}
        <details className="fallback-settings"><summary>Personalization fallbacks</summary>{availableTokens.map(t => <label key={t}>{t.replaceAll('_', ' ')}<input value={document.fallbacks[t] || ''} maxLength={200} onChange={e => commit({ ...document, fallbacks: { ...document.fallbacks, [t]: e.target.value } }, true)}/></label>)}</details>
      </fieldset></aside></div></DragDropProvider></div>;
}
