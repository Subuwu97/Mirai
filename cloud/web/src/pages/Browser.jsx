import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Icon, { FileIcon } from '../components/Icons.jsx';
import { Avatar, Button, Confirm, ContextMenu, IconButton, Spinner } from '../components/ui.jsx';
import { NewButton } from '../components/Sidebar.jsx';
import { api } from '../lib/api.js';
import { useApp, filesFromDrop } from '../lib/app.jsx';
import { bytes, shortDate } from '../lib/format.js';

const TITLES = { shared: 'Shared with me', recent: 'Recent', starred: 'Starred', trash: 'Trash', search: 'Search results' };
const EMPTY = {
  folder: ['folderO', 'Drop files here', 'or use the “New” button.'],
  shared: ['shared', 'Files shared with you', 'When someone shares a file or folder with you, it appears here.'],
  recent: ['recent', 'No recent files', 'See all the files you’ve recently edited or opened.'],
  starred: ['star', 'No starred files', 'Add stars to things you want to find easily later.'],
  trash: ['trash', 'Trash is empty', 'Items in trash are deleted forever after 30 days.'],
  search: ['search', 'No matching results', 'Try another search or file type.'],
};

const SORTS = { name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }), modified: (a, b) => a.modified_at - b.modified_at, size: (a, b) => a.size - b.size };

export default function Browser({ mode }) {
  const { id } = useParams();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const app = useApp();
  const { version, view, setView, upload, setDialog, setPreview, trash, download, star, copyFiles, refresh, notify, me } = app;
  const folderId = mode === 'folder' ? (id || 'root') : null;
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [sel, setSel] = useState(new Set());
  const [anchor, setAnchor] = useState(null);
  const [sort, setSort] = useState({ key: mode === 'recent' ? 'modified' : 'name', dir: mode === 'recent' ? -1 : 1 });
  const [menu, setMenu] = useState(null); // { at, items }
  const [dropping, setDropping] = useState(false);
  const [dragOver, setDragOver] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const q = params.get('q') || '';
  const type = params.get('type') || '';

  const load = useCallback(() => {
    const url = mode === 'folder' ? `/folders/${folderId}` : mode === 'search' ? `/search?${new URLSearchParams({ q, type })}` : `/views/${mode}`;
    return api.get(url).then((d) => { setData(d); setErr(''); }).catch((e) => setErr(e.message));
  }, [mode, folderId, q, type]);

  useEffect(() => { setData(null); setSel(new Set()); }, [mode, folderId, q, type]);
  useEffect(() => { load(); }, [load, version]);

  const role = data?.role || (mode === 'folder' ? null : 'viewer');
  const writable = mode === 'folder' && (role === 'owner' || role === 'editor');
  const targetFolder = mode === 'folder' ? data?.folder?.id || folderId : 'root';

  const items = useMemo(() => {
    const list = [...(data?.items || [])].filter((i) => !/^(\.DS_Store|\._.*|Thumbs\.db|desktop\.ini)$/i.test(i.name));
    const cmp = SORTS[sort.key];
    if (mode === 'recent' && sort.key === 'modified') return list;
    return list.sort((a, b) => (b.folder - a.folder) || cmp(a, b) * sort.dir);
  }, [data, sort, mode]);
  const selected = items.filter((i) => sel.has(i.id));

  // ---------------------------------------------------------------- selection & opening

  const open = (item) => {
    if (mode === 'trash') return notify('To open this item, restore it from the trash first.', { label: 'Restore', onClick: () => restore([item]) });
    if (item.folder) return nav(`/folders/${item.id}`);
    const files = items.filter((i) => !i.folder);
    setPreview({ items: files, index: files.findIndex((f) => f.id === item.id) });
  };
  const click = (e, item, i) => {
    if (window.innerWidth < 640 && !sel.size) return open(item);
    if (e.shiftKey && anchor != null) {
      const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
      setSel(new Set(items.slice(a, b + 1).map((x) => x.id)));
    } else if (e.metaKey || e.ctrlKey || (window.innerWidth < 640 && sel.size)) {
      setSel((s) => { const n = new Set(s); n.has(item.id) ? n.delete(item.id) : n.add(item.id); return n; });
      setAnchor(i);
    } else { setSel(new Set([item.id])); setAnchor(i); }
  };

  useEffect(() => {
    const k = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || app.dialog || app.preview) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected.length && mode !== 'trash' && mode !== 'shared') { e.preventDefault(); trash(selected); setSel(new Set()); }
      else if (e.key === 'Enter' && selected.length === 1) open(selected[0]);
      else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); setSel(new Set(items.map((i) => i.id))); }
      else if (e.key === 'Escape') setSel(new Set());
      else if (e.key === 'F2' && selected.length === 1) setDialog({ type: 'rename', file: selected[0] });
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  });

  // ---------------------------------------------------------------- actions

  const restore = async (list) => { await api.post('/files/restore', { ids: list.map((i) => i.id) }); setSel(new Set()); refresh(); notify(list.length === 1 ? `“${list[0].name}” restored` : `${list.length} items restored`); };
  const destroy = (list) => setConfirm({
    title: 'Delete forever?', body: `${list.length === 1 ? `“${list[0].name}”` : `${list.length} items`} will be deleted forever and you won’t be able to restore ${list.length === 1 ? 'it' : 'them'}.`,
    confirm: 'Delete forever', danger: true, onConfirm: async () => { await api.post('/files/delete', { ids: list.map((i) => i.id) }); setSel(new Set()); refresh(); notify('Deleted forever'); },
  });
  const copyLink = async (item) => {
    const s = await api.put(`/files/${item.id}/link`, {});
    await navigator.clipboard?.writeText(s.link.url).catch(() => {});
    notify('Link copied — anyone with the link can view', { label: 'Settings', onClick: () => setDialog({ type: 'share', file: item }) });
  };
  const leave = async (item) => {
    const s = await api.get(`/files/${item.id}/shares`);
    const mine = s.people.find((p) => p.email === me.user.email);
    if (mine) { await api.del(`/shares/${mine.id}`); refresh(); notify(`Removed “${item.name}” from Shared with me`); }
  };

  const actionsFor = (list) => {
    const one = list.length === 1 ? list[0] : null;
    if (mode === 'trash') return [
      { label: 'Restore', icon: 'restore', onClick: () => restore(list) },
      { label: 'Delete forever', icon: 'deleteForever', onClick: () => destroy(list) },
    ];
    const canEdit = list.every((i) => i.owner.me) || writable;
    const allStarred = list.every((i) => i.starred);
    return [
      one && { label: one.folder ? 'Open' : 'Preview', icon: one.folder ? 'folderO' : 'zoomIn', onClick: () => open(one) },
      { label: 'Download', icon: 'download', onClick: () => download(list) },
      { divider: true },
      one && canEdit && { label: 'Rename', icon: 'edit', hint: 'F2', onClick: () => setDialog({ type: 'rename', file: one }) },
      list.every((i) => !i.folder) && { label: 'Make a copy', icon: 'copy', onClick: () => copyFiles(list) },
      { divider: true },
      one && { label: 'Share', icon: 'share', onClick: () => setDialog({ type: 'share', file: one }) },
      one && canEdit && { label: 'Copy link', icon: 'link', onClick: () => copyLink(one) },
      { divider: true },
      canEdit && { label: 'Move', icon: 'move', onClick: () => setDialog({ type: 'move', files: list }) },
      list.every((i) => i.owner.me) && { label: allStarred ? 'Remove from Starred' : 'Add to Starred', icon: 'star', onClick: () => star(list, !allStarred) },
      one && { label: 'File information', icon: 'info', onClick: () => setDialog({ type: 'details', file: one }) },
      { divider: true },
      canEdit && { label: 'Move to trash', icon: 'trash', hint: 'Del', onClick: () => { trash(list); setSel(new Set()); } },
      mode === 'shared' && one && !one.owner.me && { label: 'Remove from Shared with me', icon: 'close', onClick: () => leave(one) },
    ].filter(Boolean).filter((x, i, a) => !x.divider || (i > 0 && !a[i - 1].divider && i < a.length - 1));
  };

  const contextMenu = (e, item, i) => {
    e.preventDefault();
    let list = selected;
    if (!sel.has(item.id)) { setSel(new Set([item.id])); setAnchor(i); list = [item]; }
    setMenu({ at: { x: e.clientX, y: e.clientY }, items: actionsFor(list) });
  };
  const backgroundMenu = (e) => {
    if (!writable) return;
    e.preventDefault();
    setSel(new Set());
    setMenu({ at: { x: e.clientX, y: e.clientY }, items: [
      { label: 'New folder', icon: 'newFolder', onClick: () => setDialog({ type: 'newFolder', parent: targetFolder }) },
      { label: 'File upload', icon: 'upload', onClick: () => document.getElementById('mc-upload-files')?.click() },
    ] });
  };

  // ---------------------------------------------------------------- drag & drop

  const moveTo = async (ids, dest) => {
    if (!ids.length || ids.includes(dest)) return;
    await api.post('/files/move', { ids, parent_id: dest }).catch((e) => notify(e.message));
    setSel(new Set());
    refresh();
    notify(`${ids.length === 1 ? '1 item' : `${ids.length} items`} moved`);
  };
  const onDropOnto = async (e, dest) => {
    e.preventDefault(); e.stopPropagation();
    setDropping(false); setDragOver(null);
    const internal = e.dataTransfer.getData('application/x-mc-ids');
    if (internal) return moveTo(JSON.parse(internal), dest);
    if ((dest === targetFolder && !writable) || !e.dataTransfer.files?.length) return;
    upload(await filesFromDrop(e.dataTransfer), dest);
  };
  const dragStart = (e, item) => {
    const ids = sel.has(item.id) ? [...sel] : [item.id];
    if (!sel.has(item.id)) setSel(new Set([item.id]));
    e.dataTransfer.setData('application/x-mc-ids', JSON.stringify(ids));
    e.dataTransfer.effectAllowed = 'move';
  };
  const folderDropProps = (item) => (item.folder && mode !== 'trash' ? {
    onDragOver: (e) => { e.preventDefault(); e.stopPropagation(); setDragOver(item.id); },
    onDragLeave: () => setDragOver((d) => (d === item.id ? null : d)),
    onDrop: (e) => onDropOnto(e, item.id),
  } : {});

  // ---------------------------------------------------------------- render

  const title = mode === 'folder' ? null : mode === 'search' ? (q ? `Results for “${q}”` : 'Search results') : TITLES[mode];
  const header = (
    <div className="flex items-center gap-2 px-4 sm:px-6 pt-4 pb-2 min-h-16">
      {sel.size > 0 ? (
        <div className="flex-1 flex items-center gap-1 h-12 px-2 rounded-full bg-chip">
          <IconButton icon="close" label="Clear selection" onClick={() => setSel(new Set())} />
          <span className="text-sm font-medium mr-2">{sel.size} selected</span>
          {mode === 'trash' ? (
            <>
              <IconButton icon="restore" label="Restore" onClick={() => restore(selected)} />
              <IconButton icon="deleteForever" label="Delete forever" onClick={() => destroy(selected)} />
            </>
          ) : (
            <>
              {selected.length === 1 && <IconButton icon="share" label="Share" onClick={() => setDialog({ type: 'share', file: selected[0] })} />}
              <IconButton icon="download" label="Download" onClick={() => download(selected)} />
              {(writable || selected.every((i) => i.owner.me)) && <IconButton icon="move" label="Move" onClick={() => setDialog({ type: 'move', files: selected })} />}
              {(writable || selected.every((i) => i.owner.me)) && <IconButton icon="trash" label="Move to trash" onClick={() => { trash(selected); setSel(new Set()); }} />}
              {selected.length === 1 && writable && <IconButton icon="link" label="Copy link" onClick={() => copyLink(selected[0])} />}
              <IconButton icon="more" label="More actions" onClick={(e) => setMenu({ at: { x: e.clientX, y: e.clientY + 16 }, items: actionsFor(selected) })} />
            </>
          )}
        </div>
      ) : mode === 'folder' && data ? (
        <nav className="flex-1 flex items-center min-w-0 text-[22px] overflow-x-auto no-scrollbar">
          {data.path.map((p, i) => (
            <span key={p.id} className="flex items-center shrink-0">
              {i > 0 && <Icon name="chevronRight" size={22} className="text-fg2" />}
              {i < data.path.length - 1 ? (
                <Link to={p.id === 'shared' ? '/shared' : i === 0 && p.name === 'My Drive' ? '/drive' : `/folders/${p.id}`}
                  onDragOver={(e) => { if (p.id !== 'shared') { e.preventDefault(); setDragOver(p.id); } }} onDragLeave={() => setDragOver(null)} onDrop={(e) => p.id !== 'shared' && onDropOnto(e, p.id)}
                  className={`px-3 py-1 rounded-full hover:bg-hover truncate max-w-[220px] text-fg2 ${dragOver === p.id ? 'bg-selected' : ''}`}>{p.name}</Link>
              ) : (
                <span className="px-3 py-1 truncate max-w-[340px]">{p.name}</span>
              )}
            </span>
          ))}
          {role && role !== 'owner' && <span className="ml-2 text-xs px-2 py-0.5 rounded-full bg-chip text-fg2 shrink-0">{role === 'editor' ? 'Can edit' : 'View only'}</span>}
        </nav>
      ) : (
        <h1 className="flex-1 text-[22px] px-2 truncate">{title}</h1>
      )}
      <div className="flex items-center gap-1 shrink-0">
        {mode === 'trash' && items.length > 0 && !sel.size && <Button variant="text" onClick={() => destroy(items.filter(() => true))}>Empty trash</Button>}
        <div className="flex rounded-full border border-line overflow-hidden">
          <button type="button" aria-label="List layout" onClick={() => setView('list')} className={`h-8 px-3 grid place-items-center ${view === 'list' ? 'bg-nav' : 'hover:bg-hover'}`}><Icon name={view === 'list' ? 'check' : 'list'} size={18} /></button>
          <button type="button" aria-label="Grid layout" onClick={() => setView('grid')} className={`h-8 px-3 grid place-items-center border-l border-line ${view === 'grid' ? 'bg-nav' : 'hover:bg-hover'}`}><Icon name={view === 'grid' ? 'check' : 'grid'} size={18} /></button>
        </div>
      </div>
    </div>
  );

  const sortHeader = (key, label, cls = '') => (
    <button type="button" onClick={() => setSort((s) => ({ key, dir: s.key === key ? -s.dir : 1 }))} className={`flex items-center gap-1 hover:text-fg ${cls}`}>
      {label}{sort.key === key && <Icon name={sort.dir > 0 ? 'arrowUp' : 'arrowDown'} size={16} />}
    </button>
  );

  let body;
  if (err) body = <div className="p-10 text-center text-fg2">{err}</div>;
  else if (!data) body = <div className="p-10 grid place-items-center"><Spinner /></div>;
  else if (!items.length) {
    const [icon, h, p] = EMPTY[mode] || EMPTY.folder;
    body = (
      <div className="flex flex-col items-center justify-center text-center py-20 px-6 text-fg2">
        <div className="w-40 h-40 rounded-full bg-chip grid place-items-center mb-6"><Icon name={icon} size={72} className="text-accent" /></div>
        <div className="text-[22px] text-fg">{mode === 'folder' && !writable ? 'This folder is empty' : h}</div>
        <p className="mt-2 text-sm">{mode === 'folder' && !writable ? '' : p}</p>
        {mode === 'folder' && writable && <div className="mt-6 sm:hidden"><NewButton folderId={targetFolder} compact /></div>}
      </div>
    );
  } else if (view === 'grid') {
    const folders = items.filter((i) => i.folder);
    const files = items.filter((i) => !i.folder);
    body = (
      <div className="px-4 sm:px-6 pb-24">
        {folders.length > 0 && <h2 className="text-sm font-medium py-3">Folders</h2>}
        <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(200px,1fr))]">
          {folders.map((f) => { const i = items.indexOf(f); return (
            <div key={f.id} draggable={mode !== 'trash'} onDragStart={(e) => dragStart(e, f)} {...folderDropProps(f)}
              onClick={(e) => click(e, f, i)} onDoubleClick={() => open(f)} onContextMenu={(e) => contextMenu(e, f, i)}
              className={`flex items-center gap-3 h-12 pl-4 pr-1 rounded-xl cursor-default select-none ${sel.has(f.id) || dragOver === f.id ? 'bg-selected' : 'bg-chip hover:brightness-95 dark:hover:brightness-110'}`}>
              <FileIcon kind="folder" shared={f.shared} /><span className="flex-1 truncate text-sm font-medium">{f.name}</span>
              <IconButton icon="more" label="More actions" size={32} onClick={(e) => { e.stopPropagation(); contextMenu(e, f, i); }} />
            </div>
          ); })}
        </div>
        {files.length > 0 && <h2 className="text-sm font-medium py-3 mt-3">Files</h2>}
        <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(200px,1fr))]">
          {files.map((f) => { const i = items.indexOf(f); return (
            <div key={f.id} draggable={mode !== 'trash'} onDragStart={(e) => dragStart(e, f)}
              onClick={(e) => click(e, f, i)} onDoubleClick={() => open(f)} onContextMenu={(e) => contextMenu(e, f, i)}
              className={`rounded-xl p-2 pt-1 cursor-default select-none ${sel.has(f.id) ? 'bg-selected' : 'bg-chip hover:brightness-95 dark:hover:brightness-110'}`}>
              <div className="flex items-center gap-2 h-10 pl-1"><FileIcon kind={f.kind} size={18} /><span className="flex-1 truncate text-sm font-medium">{f.name}</span>
                <IconButton icon="more" label="More actions" size={32} onClick={(e) => { e.stopPropagation(); contextMenu(e, f, i); }} /></div>
              <div className="aspect-[4/3] rounded-lg bg-surface overflow-hidden grid place-items-center relative">
                {f.thumb ? <img src={`${f.thumb}&s=m`} alt="" loading="lazy" className="w-full h-full object-cover" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <FileIcon kind={f.kind} size={64} />}
                {f.kind === 'video' && f.thumb && <span className="absolute w-10 h-10 rounded-full bg-black/55 text-white grid place-items-center"><Icon name="play" size={24} /></span>}
              </div>
            </div>
          ); })}
        </div>
      </div>
    );
  } else {
    body = (
      <div className="pb-24" role="grid">
        <div className="sticky top-0 z-10 bg-surface grid grid-cols-[1fr_auto] md:grid-cols-[minmax(0,1fr)_170px_150px_100px_48px] items-center h-12 px-4 sm:px-6 border-b border-line text-sm font-medium text-fg2">
          {sortHeader('name', 'Name')}
          <span className="hidden md:block">{mode === 'trash' ? 'Trashed' : 'Owner'}</span>
          {sortHeader('modified', mode === 'recent' ? 'Last opened or modified' : 'Last modified', 'hidden md:flex')}
          {sortHeader('size', 'File size', 'hidden md:flex')}
          <span />
        </div>
        {items.map((f, i) => (
          <div key={f.id} role="row" aria-selected={sel.has(f.id)} draggable={mode !== 'trash'} onDragStart={(e) => dragStart(e, f)} {...folderDropProps(f)}
            onClick={(e) => click(e, f, i)} onDoubleClick={() => open(f)} onContextMenu={(e) => contextMenu(e, f, i)}
            className={`group grid grid-cols-[1fr_auto] md:grid-cols-[minmax(0,1fr)_170px_150px_100px_48px] items-center h-12 px-4 sm:px-6 border-b border-line text-sm cursor-default select-none ${sel.has(f.id) || dragOver === f.id ? 'bg-selected' : 'hover:bg-hover'}`}>
            <span className="flex items-center gap-4 min-w-0">
              {f.thumb && f.kind === 'image' ? <img src={f.thumb} alt="" loading="lazy" className="w-6 h-6 rounded object-cover shrink-0" onError={(e) => { e.currentTarget.replaceWith(document.createElement('span')); }} /> : <FileIcon kind={f.kind} shared={f.shared} />}
              <span className="truncate font-medium">{f.name}</span>
              {f.shared && !f.folder && <Icon name="shared" size={16} className="text-fg2" />}
              {f.starred && <Icon name="star" filled size={16} className="text-fg2" />}
            </span>
            <span className="hidden md:flex items-center gap-2 text-fg2 truncate">
              {mode === 'trash' ? shortDate(f.trashed_at) : <><Avatar src={f.owner.picture} name={f.owner.name} size={24} />{f.owner.me ? 'me' : f.owner.name}</>}
            </span>
            <span className="hidden md:block text-fg2">{shortDate(mode === 'recent' ? Math.max(f.modified_at, f.viewed_at || 0) : f.modified_at)}</span>
            <span className="hidden md:block text-fg2">{f.folder ? '—' : bytes(f.size)}</span>
            <span className="flex justify-end"><IconButton icon="more" label="More actions" size={36} onClick={(e) => { e.stopPropagation(); contextMenu(e, f, i); }} /></span>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col relative"
      onDragOver={(e) => { if (writable && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDropping(false); }}
      onDrop={(e) => onDropOnto(e, targetFolder)}>
      {header}
      <div className="flex-1 overflow-y-auto scroll-thin" onClick={(e) => e.target === e.currentTarget && setSel(new Set())} onContextMenu={(e) => { if (e.target === e.currentTarget) backgroundMenu(e); }}>
        {body}
        <div className="h-24" onClick={() => setSel(new Set())} onContextMenu={backgroundMenu} />
      </div>
      {dropping && (
        <div className="absolute inset-2 rounded-2xl border-2 border-accent bg-accent/10 pointer-events-none grid place-items-end justify-center pb-10">
          <div className="px-6 py-3 rounded-full bg-accent text-accent-fg text-sm shadow-lg flex items-center gap-2"><Icon name="upload" />Drop files to upload them to {data?.folder?.parent_id ? `“${data.folder.name}”` : 'My Drive'}</div>
        </div>
      )}
      {writable && <input id="mc-upload-files" type="file" multiple hidden onChange={(e) => { upload(e.target.files, targetFolder); e.target.value = ''; }} />}
      <ContextMenu at={menu?.at} items={menu?.items || []} onClose={() => setMenu(null)} />
      <Confirm open={!!confirm} {...(confirm || {})} onClose={() => setConfirm(null)} />
    </div>
  );
}
