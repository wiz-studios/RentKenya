import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import FinanceApp from './finance/FinanceApp';
createRoot(document.getElementById('root')!).render(<StrictMode><FinanceApp/></StrictMode>);
