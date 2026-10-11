import { Link } from 'react-router-dom';
import { Logo } from '../components/Icons.jsx';

export default function NotFound() {
  return (
    <div className="flex flex-col items-center text-center py-24 px-6 gap-6">
      <svg viewBox="0 0 200 120" width="220" aria-hidden="true">
        <path d="M0 80c25 0 30-30 55-30s30 30 55 30 30-55 60-55c15 0 22 8 30 18v87H0z" fill="var(--color-accent)" opacity=".18" />
        <path d="M0 95c25 0 30-22 55-22s30 22 55 22 30-40 60-40c15 0 22 6 30 13v52H0z" fill="var(--color-accent)" opacity=".35" />
      </svg>
      <p className="text-lg">This page isn't available. Sorry about that.<br />The tide must have carried it away.</p>
      <Link to="/"><Logo /></Link>
    </div>
  );
}
