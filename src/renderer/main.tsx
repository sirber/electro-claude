import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatView } from './components/Chat';
import { Sidebar } from './components/Sidebar';
import { store, useApp } from './store';
import './styles.css';

function App() {
  const activeId = useApp((s) => s.activeId);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        store.newConversation();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <Sidebar />
      {activeId ? <ChatView key={activeId} id={activeId} /> : <main className="main" />}
    </div>
  );
}

store.init();
createRoot(document.getElementById('root')!).render(<App />);
