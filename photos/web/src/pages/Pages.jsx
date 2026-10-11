import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Icon, { Logo } from '../components/Icons.jsx';
import PhotoGrid, { MoreLoader } from '../components/PhotoGrid.jsx';
import { SelectionBar, UploadButton } from '../components/Chrome.jsx';
import { Button, Confirm, IconButton, Menu, Spinner } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';

function Page({ title, actions, children, sub }) {
  return (
    <div className="px-3 sm:px-6 pb-24">
      {title !== undefined && (
        <div className="flex items-center gap-2 min-h-16 py-3">
          <div className="flex-1 min-w-0">{typeof title === 'string' ? <h1 className="text-[22px] truncate">{title}</h1> : title}{sub && <p className="text-sm text-fg2">{sub}</p>}</div>
          {actions}
        </div>
      )}
      {children}
    </div>
  );
}

function Empty({ icon, title, text, children }) {
  return (
    <div className="flex flex-col items-center text-center py-20 text-fg2">
      <div className="w-40 h-40 rounded-full bg-chip grid place-items-center mb-6"><Icon name={icon} size={72} className="text-accent" /></div>
      <div className="text-[22px] text-fg">{title}</div>
      <p className="mt-2 text-sm max-w-md">{text}</p>
      {children && <div className="mt-6">{children}</div>}
    </div>
  );
}

/** Selection state + opening the viewer, shared by every page that shows a grid. */
function useGrid(items, context) {
  const { setViewer } = useApp();
  const [selected, setSelected] = useState(new Set());
  const open = (it) => setViewer({ items, index: items.findIndex((x) => x.id === it.id), context });
  return { selected, setSelected, open };
}

// ---------------------------------------------------------------- timeline (Photos, Favorites, Archive)

export function Timeline({ filter }) {
  const { version } = useApp();
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(undefined);
  const [indexing, setIndexing] = useState(0);
  const loading = useRef(false);
  const q = filter ? `&${filter}=1` : '';
  const load = useCallback(async (before) => {
    if (loading.current) return;
    loading.current = true;
    try {
      const r = await api.get(`/timeline?limit=240${before ? `&before=${before}` : ''}${q}`);
      setItems((x) => (before ? [...x, ...r.items] : r.items));
      setNext(r.next);
      setIndexing(r.indexing);
    } finally { loading.current = false; }
  }, [q]);
  useEffect(() => { setItems([]); setNext(undefined); load(); }, [load, version]);
  // While new uploads are being processed, check back for them.
  useEffect(() => { if (!indexing) return undefined; const t = setTimeout(() => load(), 4000); return () => clearTimeout(t); }, [indexing, load]);
  const g = useGrid(items, filter || 'timeline');
  const titles = { favorites: 'Favorites', archived: 'Archive' };
  const empty = filter === 'favorites' ? <Empty icon="heart" title="No favorites yet" text="Tap the heart on photos and videos you love to find them here." />
    : filter === 'archived' ? <Empty icon="archive" title="Nothing archived" text="Archive photos to hide them from your timeline without deleting them. They stay in albums and search." />
      : <Empty icon="photos" title="Ready to add some photos?" text="Upload photos and videos, or back up your phone. They’re stored in your Minami Cloud “Photos” folder."><UploadButton className="h-10 px-6 rounded-full bg-accent text-accent-fg text-sm font-medium"><span className="flex items-center gap-2"><Icon name="upload" size={18} />Upload photos</span></UploadButton></Empty>;
  return (
    <>
      <SelectionBar {...g} items={items} archived={filter === 'archived'} />
      <Page title={filter ? titles[filter] : undefined}>
        {indexing > 0 && <p className="text-xs text-fg2 pt-3">Processing {indexing} new item{indexing === 1 ? '' : 's'}…</p>}
        {next === undefined && !items.length ? <div className="py-20 grid place-items-center"><Spinner /></div>
          : <PhotoGrid items={items} selected={g.selected} onSelect={g.setSelected} onOpen={g.open} empty={empty} />}
        <MoreLoader active={!!next} onMore={() => load(next)} />
      </Page>
    </>
  );
}

// ---------------------------------------------------------------- explore: people & places

export function Explore() {
  const { peopleVersion, faces } = useApp();
  const [people, setPeople] = useState(null);
  const [places, setPlaces] = useState(null);
  useEffect(() => { api.get('/people').then(setPeople); }, [peopleVersion]);
  useEffect(() => { api.get('/places').then(setPlaces); }, []);
  return (
    <Page title="Explore">
      <h2 className="text-base font-medium mt-2 mb-3 flex items-center gap-2">People{(people?.pending > 0 || faces.running) && <span className="text-xs font-normal text-fg2">· looking at {people?.pending ?? faces.left} more photos</span>}</h2>
      {!people ? <Spinner /> : people.people.filter((p) => !p.hidden).length ? (
        <div className="flex gap-4 overflow-x-auto no-scrollbar pb-2">
          {people.people.filter((p) => !p.hidden).map((p) => (
            <Link key={p.id} to={`/people/${p.id}`} className="flex flex-col items-center gap-2 w-24 shrink-0">
              <img src={p.cover} alt="" className="w-24 h-24 rounded-full object-cover bg-chip" />
              <span className="text-sm text-center truncate w-full">{p.name || <span className="text-fg2">Add a name</span>}</span>
            </Link>
          ))}
        </div>
      ) : <p className="text-sm text-fg2">{faces.unavailable ? 'Face grouping needs a browser with WebGL.' : 'People appear here once the same face is found in at least two photos. Grouping happens in your browser while Photos is open.'}</p>}

      <h2 className="text-base font-medium mt-10 mb-3">Places</h2>
      {!places ? <Spinner /> : places.length ? (
        <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(150px,1fr))]">
          {places.map((p) => (
            <Link key={`${p.country}/${p.city}`} to={`/places/${encodeURIComponent(p.country)}/${encodeURIComponent(p.city)}`} className="relative aspect-square rounded-2xl overflow-hidden bg-chip group">
              <img src={p.cover} alt="" loading="lazy" className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
              <span className="absolute inset-x-0 bottom-0 p-3 pt-10 bg-gradient-to-t from-black/70 to-transparent text-white">
                <span className="block font-medium truncate">{p.city}</span><span className="block text-xs opacity-80 truncate">{p.country} · {p.count}</span>
              </span>
            </Link>
          ))}
        </div>
      ) : <p className="text-sm text-fg2">Photos with location info are grouped by where they were taken.</p>}
    </Page>
  );
}

export function Person() {
  const { id } = useParams();
  const nav = useNavigate();
  const { peopleVersion, notify } = useApp();
  const [p, setP] = useState(null);
  const [name, setName] = useState('');
  const load = useCallback(() => api.get(`/people/${id}`).then((x) => { setP(x); setName(x.name); }).catch(() => nav('/explore')), [id, nav]);
  useEffect(() => { load(); }, [load, peopleVersion]);
  const g = useGrid(p?.items || [], 'person');
  const save = async () => {
    if (name.trim() === (p.name || '')) return;
    const r = await api.patch(`/people/${id}`, { name: name.trim() });
    if (r.merged_into) { notify(`Merged with the existing “${name.trim()}”`); nav(`/people/${r.merged_into}`, { replace: true }); } else load();
  };
  const remove = async () => {
    const faceIds = [];
    for (const fid of g.selected) { const d = await api.get(`/photos/${fid}`); d.faces.filter((f) => f.person_id === id).forEach((f) => faceIds.push(f.id)); }
    await Promise.all(faceIds.map((f) => api.del(`/faces/${f}/person`)));
    g.setSelected(new Set()); load(); notify(`Removed from ${p.name || 'this person'}`);
  };
  if (!p) return <div className="py-20 grid place-items-center"><Spinner /></div>;
  return (
    <>
      <SelectionBar {...g} items={p.items} extra={<IconButton icon="close" label="Not this person" onClick={remove} />} />
      <Page title={(
        <div className="flex items-center gap-4">
          <IconButton icon="back" label="Back" onClick={() => nav('/explore')} />
          <img src={p.cover} alt="" className="w-14 h-14 rounded-full object-cover" />
          <input value={name} onChange={(e) => setName(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} placeholder="Add a name"
            className="text-[22px] bg-transparent outline-none border-b border-transparent focus:border-accent min-w-0 flex-1" />
        </div>
      )} sub={`${p.items.length} photo${p.items.length === 1 ? '' : 's'} · naming two groups the same merges them`}
        actions={<Menu align="right" width={220} trigger={({ toggle }) => <IconButton icon="more" label="More" onClick={toggle} />}
          items={[{ label: p.hidden ? 'Show in People' : 'Hide from People', icon: 'close', onClick: async () => { await api.patch(`/people/${id}`, { hidden: !p.hidden }); load(); } }]} />}>
        <PhotoGrid items={p.items} selected={g.selected} onSelect={g.setSelected} onOpen={g.open} />
      </Page>
    </>
  );
}

export function Place() {
  const { country, city } = useParams();
  const nav = useNavigate();
  const [items, setItems] = useState(null);
  useEffect(() => { api.get(`/places/photos?${new URLSearchParams({ country, city })}`).then((r) => setItems(r.items)); }, [country, city]);
  const g = useGrid(items || [], 'place');
  return (
    <>
      <SelectionBar {...g} items={items || []} />
      <Page title={<div className="flex items-center gap-2"><IconButton icon="back" label="Back" onClick={() => nav('/explore')} /><h1 className="text-[22px]">{city}</h1></div>} sub={country}>
        {!items ? <Spinner /> : <PhotoGrid items={items} selected={g.selected} onSelect={g.setSelected} onOpen={g.open} />}
      </Page>
    </>
  );
}

// ---------------------------------------------------------------- albums

export function Albums() {
  const { version } = useApp();
  const nav = useNavigate();
  const [albums, setAlbums] = useState(null);
  useEffect(() => { api.get('/albums').then(setAlbums); }, [version]);
  const create = async () => { const a = await api.post('/albums', { title: 'Untitled album' }); nav(`/albums/${a.id}?edit=1`); };
  return (
    <Page title="Albums" actions={<Button variant="tonal" onClick={create}><Icon name="add" size={18} />Create album</Button>}>
      {!albums ? <Spinner /> : !albums.length ? <Empty icon="album" title="No albums yet" text="Select photos and choose “Add to album”, or create one here." /> : (
        <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(170px,1fr))]">
          {albums.map((a) => (
            <Link key={a.id} to={`/albums/${a.id}`} className="group">
              <div className="aspect-square rounded-2xl overflow-hidden bg-chip grid place-items-center">
                {a.cover ? <img src={a.cover} alt="" loading="lazy" className="w-full h-full object-cover group-hover:scale-105 transition-transform" /> : <Icon name="album" size={48} className="text-fg2" />}
              </div>
              <div className="mt-2 text-sm font-medium truncate flex items-center gap-1">{a.title}{a.share_url && <Icon name="link" size={14} className="text-fg2" />}</div>
              <div className="text-xs text-fg2">{a.count} item{a.count === 1 ? '' : 's'}</div>
            </Link>
          ))}
        </div>
      )}
    </Page>
  );
}

export function Album() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const { version, refresh, notify } = useApp();
  const [a, setA] = useState(null);
  const [title, setTitle] = useState('');
  const [confirm, setConfirm] = useState(false);
  const load = useCallback(() => api.get(`/albums/${id}`).then((x) => { setA(x); setTitle(x.title); }).catch(() => nav('/albums')), [id, nav]);
  useEffect(() => { load(); }, [load, version]);
  const g = useGrid(a?.items || [], 'album');
  if (!a) return <div className="py-20 grid place-items-center"><Spinner /></div>;
  const saveTitle = async () => { if (title.trim() !== a.title) { await api.patch(`/albums/${id}`, { title: title.trim() }); load(); } };
  const share = async () => {
    const r = a.share_url ? a : await api.post(`/albums/${id}/share`);
    await navigator.clipboard?.writeText(r.share_url).catch(() => {});
    load(); notify('Link copied — anyone with it can see this album', { label: 'Stop sharing', onClick: async () => { await api.del(`/albums/${id}/share`); load(); notify('The link no longer works'); } });
  };
  const removeSel = async () => { await api.post(`/albums/${id}/remove`, { ids: [...g.selected] }); g.setSelected(new Set()); load(); notify('Removed from album'); };
  return (
    <>
      <SelectionBar {...g} items={a.items} trash={false}
        extra={<>
          <IconButton icon="close" label="Remove from album" onClick={removeSel} />
          {g.selected.size === 1 && <IconButton icon="image" label="Use as album cover" onClick={async () => { await api.patch(`/albums/${id}`, { cover_id: [...g.selected][0] }); g.setSelected(new Set()); refresh(); notify('Album cover updated'); }} />}
        </>} />
      <Page title={(
        <div className="flex items-center gap-2">
          <IconButton icon="back" label="Albums" onClick={() => nav('/albums')} />
          <input value={title} autoFocus={params.get('edit') === '1'} onFocus={(e) => params.get('edit') === '1' && e.target.select()} onChange={(e) => setTitle(e.target.value)} onBlur={saveTitle} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            className="text-[28px] font-head font-light bg-transparent outline-none border-b border-transparent focus:border-accent min-w-0 flex-1" />
        </div>
      )} sub={`${a.count} item${a.count === 1 ? '' : 's'}${a.share_url ? ' · shared with a link' : ''}`}
        actions={<>
          <UploadButton albumId={id} className="flex items-center gap-2 h-10 px-4 rounded-full hover:bg-hover text-sm text-fg2"><Icon name="add" size={20} /><span className="hidden sm:inline">Add photos</span></UploadButton>
          <IconButton icon="link" label={a.share_url ? 'Copy share link' : 'Share with a link'} onClick={share} />
          <Menu align="right" width={220} trigger={({ toggle }) => <IconButton icon="more" label="More" onClick={toggle} />} items={[
            { label: 'Download all', icon: 'download', onClick: () => { location.href = `/api/download?ids=${a.items.map((i) => i.id).join(',')}`; } },
            a.share_url && { label: 'Stop sharing', icon: 'lock', onClick: async () => { await api.del(`/albums/${id}/share`); load(); notify('The link no longer works'); } },
            { label: 'Delete album', icon: 'trash', onClick: () => setConfirm(true) },
          ]} />
        </>}>
        {!a.items.length ? <Empty icon="albumAdd" title="This album is empty" text="Add photos from your timeline (select them, then “Add to album”) or upload new ones here." />
          : <PhotoGrid items={a.items} group={false} selected={g.selected} onSelect={g.setSelected} onOpen={g.open} />}
      </Page>
      <Confirm open={confirm} title="Delete album?" body="The album is deleted, but the photos and videos in it stay in your library." confirm="Delete" danger
        onClose={() => setConfirm(false)} onConfirm={async () => { await api.del(`/albums/${id}`); nav('/albums'); refresh(); }} />
    </>
  );
}

// ---------------------------------------------------------------- search & trash

export function Search() {
  const [params] = useSearchParams();
  const q = params.get('q') || '';
  const [r, setR] = useState(null);
  useEffect(() => { setR(null); api.get(`/search?q=${encodeURIComponent(q)}`).then(setR); }, [q]);
  const g = useGrid(r?.items || [], 'search');
  return (
    <>
      <SelectionBar {...g} items={r?.items || []} />
      <Page title={`“${q}”`} sub="Searches people, places, albums, file names, cameras, years and months">
        {!r ? <Spinner /> : (
          <>
            {(r.people.length > 0 || r.albums.length > 0) && (
              <div className="flex gap-4 overflow-x-auto no-scrollbar pb-4">
                {r.people.map((p) => <Link key={p.id} to={`/people/${p.id}`} className="flex flex-col items-center gap-1 w-20 shrink-0"><img src={p.cover} alt="" className="w-20 h-20 rounded-full object-cover" /><span className="text-xs truncate w-full text-center">{p.name}</span></Link>)}
                {r.albums.map((a) => <Link key={a.id} to={`/albums/${a.id}`} className="flex flex-col items-center gap-1 w-20 shrink-0"><span className="w-20 h-20 rounded-xl bg-chip overflow-hidden grid place-items-center">{a.cover ? <img src={a.cover} alt="" className="w-full h-full object-cover" /> : <Icon name="album" />}</span><span className="text-xs truncate w-full text-center">{a.title}</span></Link>)}
              </div>
            )}
            <PhotoGrid items={r.items} selected={g.selected} onSelect={g.setSelected} onOpen={g.open}
              empty={<Empty icon="search" title="No results" text="Try a person’s name, a city or country, a year, a month, or “videos”." />} />
          </>
        )}
      </Page>
    </>
  );
}

export function Trash() {
  const { version, refresh, notify } = useApp();
  const [r, setR] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [confirm, setConfirm] = useState(null);
  useEffect(() => { api.get('/trash').then(setR); }, [version]);
  const { setViewer } = useApp();
  const ids = [...selected];
  return (
    <>
      {selected.size > 0 && (
        <div className="sticky top-0 z-30 flex items-center gap-2 h-16 px-2 bg-surface shadow-md">
          <IconButton icon="close" label="Clear selection" onClick={() => setSelected(new Set())} />
          <span className="mr-auto">{selected.size} selected</span>
          <Button variant="text" onClick={async () => { await api.post('/photos/restore', { ids }); setSelected(new Set()); refresh(); notify('Restored'); }}><Icon name="restore" size={18} />Restore</Button>
          <Button variant="text" onClick={() => setConfirm(ids)}><Icon name="deleteForever" size={18} />Delete forever</Button>
        </div>
      )}
      <Page title="Trash" sub={r ? `Items are deleted forever after ${r.days} days` : ''}
        actions={r?.items.length > 0 && !selected.size && <Button variant="text" onClick={() => setConfirm(r.items.map((i) => i.id))}>Empty trash</Button>}>
        {!r ? <Spinner /> : <PhotoGrid items={r.items} group={false} selected={selected} onSelect={setSelected}
          onOpen={(it) => setViewer({ items: [it], index: 0, context: 'single', shared: false })}
          empty={<Empty icon="trash" title="Trash is empty" text="Deleted photos and videos stay here until they’re removed for good." />} />}
      </Page>
      <Confirm open={!!confirm} title="Delete forever?" body={`${confirm?.length} item(s) will be removed from Photos and Minami Cloud for good.`} confirm="Delete forever" danger
        onClose={() => setConfirm(null)} onConfirm={async () => { await api.post('/photos/delete', { ids: confirm }); setSelected(new Set()); refresh(); }} />
    </>
  );
}

// ---------------------------------------------------------------- shared album (anyone with the link)

export function SharedAlbum() {
  const { token } = useParams();
  const { setViewer, me } = useApp();
  const [a, setA] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { api.get(`/shared/${token}`).then(setA).catch((e) => setErr(e.message)); }, [token]);
  useEffect(() => { if (a) document.title = `${a.title} – ${me.brand || 'Mirai'} Photos`; }, [a, me.brand]);
  return (
    <div className="h-full overflow-y-auto scroll-thin">
      <header className="h-16 flex items-center gap-3 px-4 border-b border-line bg-surface sticky top-0 z-10">
        <a href="/"><Logo name={`${me.brand || 'Mirai'} Photos`} /></a><span className="flex-1" />
        {a && <a href={`/api/shared/${token}/download`} className="h-10 px-5 rounded-full bg-nav text-sm flex items-center gap-2"><Icon name="download" size={18} />Download all</a>}
      </header>
      {err ? <Empty icon="lock" title="Album not available" text={err} /> : !a ? <div className="py-20 grid place-items-center"><Spinner /></div> : (
        <Page title={a.title} sub={`Shared by ${a.owner?.name} · ${a.items.length} item${a.items.length === 1 ? '' : 's'}`}>
          <PhotoGrid items={a.items} group={false} onOpen={(it) => setViewer({ items: a.items, index: a.items.indexOf(it), shared: true })} />
        </Page>
      )}
    </div>
  );
}
