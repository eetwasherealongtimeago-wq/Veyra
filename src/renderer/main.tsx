import { createRoot } from 'react-dom/client';

function App() {
  return <div style={{ color: '#ddd', font: '13px system-ui', padding: 20 }}>Veyra boot OK</div>;
}

createRoot(document.getElementById('root')!).render(<App />);
window.veyra.app.reportReady();
