import { createRoot } from 'react-dom/client';
import { DesignLab } from './design-lab.js';
import '../../styles/base.css';

const root = document.getElementById('root');
if (!root) throw new Error('Design lab root is missing');
createRoot(root).render(<DesignLab />);
