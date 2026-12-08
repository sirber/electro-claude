import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatView } from './components/Chat';
import { Sidebar } from './components/Sidebar';
import { store, useApp } from './store';
import './styles.css';

function App() {
  const activeId = useApp((s) => s.activeId);
  // Conversations that wait for you or have new messages.
  const attention = useApp(
    (s) => Object.values(s.states).filter((st) => st.permissions.length > 0).length + Object.keys(s.unread).filter((id) => !s.states[id]?.permissions.length).length,
  );

  useEffect(() => {
    document.title = attention ? `(${attention}) Electro Claude` : 'Electro Claude';
    window.api.setBadgeCount(attention);
  }, [attention]);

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
