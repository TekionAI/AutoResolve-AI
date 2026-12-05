import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'
import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from './context/AuthContext'
import { ThemeProvider, useTheme } from './context/ThemeContext'
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import { registerPwa } from './pwa';
import { startTableLabels } from './utils/tableLabels';

// #60: service worker + install prompt for the technician app
registerPwa();

// phones: label table cells so .rtable rows stack as cards
startTableLabels();

// toasts follow the light / dark theme
function ThemedToasts() {
  const { theme } = useTheme();
  return <ToastContainer theme={theme} position="bottom-right" />;
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ThemeProvider>
      <BrowserRouter>
        <AuthProvider>
          <App />
          <ThemedToasts />
        </AuthProvider>
      </BrowserRouter>
    </ThemeProvider>
  </React.StrictMode>,
)