import { createRoot } from 'react-dom/client';
import { App } from './shell.tsx';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);
