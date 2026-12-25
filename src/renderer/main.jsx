import React from 'react';
import { createRoot } from 'react-dom/client';
import HistoryModel from '../shared/task-history.js';
import './styles/style.css';
import './styles/components.css';
import './styles/theme.css';
import './styles/workspace-2.css';
import { BackendProvider } from './backend.jsx';
import { App } from './App.jsx';

globalThis.HistoryModel = HistoryModel;
createRoot(document.getElementById('root')).render(
  <BackendProvider backend={window.api}>
    <App />
  </BackendProvider>
);
