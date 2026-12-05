import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'
import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from './context/AuthContext'
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import { registerPwa } from './pwa';
import { startTableLabels } from './utils/tableLabels';

// #60: service worker + install prompt for the technician app
registerPwa();

// phones: label table cells so .rtable rows stack as cards
startTableLabels();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
        <ToastContainer theme="dark" position="bottom-right" />
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>,
)