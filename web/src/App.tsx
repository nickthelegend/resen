import { useEffect, useState } from 'react';
import Landing from './Landing';
import Terminal, { AppHeader } from './Terminal';
import { Link, State } from './ui';

function useRoute() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => { const on = () => setPath(location.pathname); addEventListener('popstate', on); return () => removeEventListener('popstate', on); }, []);
  return path;
}

export default function App() {
  const path = useRoute().replace(/\/$/, '') || '/';
  const page = path === '/' ? 'home' : path === '/desk' || path === '/app' ? 'desk' : 'missing';
  useEffect(() => { document.title = page === 'home' ? 'Resen · the leash is a market' : page === 'desk' ? 'Resen · Desk aETH/aUSD' : 'Resen · Page not found'; }, [page]);
  return <div className={page === 'home' ? 'site' : 'app'}>
    <a className="skip" href="#main">Skip to content</a>
    {page === 'home' ? <Landing /> : page === 'desk' ? <Terminal />
      : <div className="term-page"><AppHeader /><main className="order" id="main"><State kind="empty" art="eye-slash" title="Page not found" action={<Link to="/desk" className="btn btn-ghost btn-sm">Open the desk</Link>}>Check the address or open the desk.</State></main></div>}
  </div>;
}
