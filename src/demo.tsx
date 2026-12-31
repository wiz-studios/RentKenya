import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import RentWorkspace from './rent-ops/RentWorkspace';

createRoot(document.getElementById('root')!).render(<StrictMode><RentWorkspace/></StrictMode>);
