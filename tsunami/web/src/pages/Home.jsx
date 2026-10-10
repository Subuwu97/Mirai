import { useState } from 'react';
import { Link } from 'react-router-dom';
import VideoCard, { Grid, CardSkeleton, ShortCard } from '../components/VideoCard.jsx';
import { Pill, Empty, Spinner, Button } from '../components/ui.jsx';
import Icon from '../components/Icons.jsx';
import { useApp, useFetch, usePaged } from '../lib/app.jsx';

export function ShortsShelf({ items }) {
  if (!items?.length) return null;
  return (
    <section className="py-6 border-y border-line my-2">
      <h2 className="flex items-center gap-2 text-xl font-bold mb-4"><Icon name="shorts" className="text-live" />Shorts</h2>
      <div className="grid gap-4 grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {items.slice(0, 6).map((v) => <ShortCard key={v.id} v={v} />)}
      </div>
    </section>
  );
}

export default function Home() {
  const { me, setUploadOpen } = useApp();
  const [chip, setChip] = useState('All');
  const chips = useFetch('/feed/chips');
  const cont = useFetch(me.user ? '/library/continue' : null);
  const url = chip === 'All' ? '/feed' : chip === 'Recently uploaded' ? '/feed?sort=new' : chip === 'Live' ? null : `/feed?category=${encodeURIComponent(chip)}`;
  const feed = usePaged(url);
  const liveNow = useFetch(chip === 'Live' ? '/live' : null);
  const live = feed.extra?.live || [];
  const shorts = feed.extra?.shorts || [];
  const allChips = ['All', ...(live.length ? ['Live'] : []), ...(chips.data || []), 'Recently uploaded'];

  const first = feed.items.slice(0, 8);
  const rest = feed.items.slice(8);
  const empty = !feed.loading && feed.items.length === 0 && !live.length && chip === 'All';

  return (
    <div className="px-4 sm:px-6 pb-12">
      <div className="sticky top-14 z-30 bg-bg -mx-4 sm:-mx-6 px-4 sm:px-6 py-3 flex gap-3 overflow-x-auto no-scrollbar">
        {allChips.map((c) => <Pill key={c} active={chip === c} onClick={() => setChip(c)}>{c}</Pill>)}
      </div>

      {empty ? (
        <Empty icon="upload" title="Tsunami is ready for its first wave">
          <p>No videos have been uploaded yet. {me.user ? 'Upload one to get things started.' : 'Sign in with your Mirai Account to upload.'}</p>
          {me.user && <Button variant="accent" className="mt-4" onClick={() => setUploadOpen(true)}>Upload video</Button>}
        </Empty>
      ) : chip === 'Live' ? (
        <Grid className="mt-4">{(liveNow.data || []).map((s) => <VideoCard key={s.id} v={s} />)}</Grid>
      ) : (
        <>
          {chip === 'All' && cont.data?.length > 0 && (
            <section className="mt-3 mb-8">
              <h2 className="text-xl font-bold mb-4">Continue watching</h2>
              <Grid>{cont.data.slice(0, 4).map((v) => <VideoCard key={v.id} v={v} />)}</Grid>
            </section>
          )}
          {chip === 'All' && live.length > 0 && (
            <section className="mt-3 mb-8">
              <h2 className="flex items-center gap-2 text-xl font-bold mb-4"><span className="live-dot w-2.5 h-2.5 rounded-full bg-live" />Live now <Link to="/live" className="ml-auto text-sm font-medium text-accent">See all</Link></h2>
              <Grid>{live.slice(0, 4).map((s) => <VideoCard key={s.id} v={s} />)}</Grid>
            </section>
          )}
          <Grid className="mt-3">
            {first.map((v) => <VideoCard key={v.id} v={v} />)}
            {feed.loading && feed.items.length === 0 && Array.from({ length: 8 }, (_, i) => <CardSkeleton key={i} />)}
          </Grid>
          {chip === 'All' && <ShortsShelf items={shorts} />}
          {rest.length > 0 && <Grid className="mt-8">{rest.map((v) => <VideoCard key={v.id} v={v} />)}</Grid>}
          {!feed.loading && feed.items.length === 0 && chip !== 'All' && <p className="text-center text-fg2 py-16">Nothing here yet.</p>}
          <div ref={feed.sentinel} className="h-10 grid place-items-center">{feed.loading && feed.items.length > 0 && <Spinner />}</div>
        </>
      )}
    </div>
  );
}
