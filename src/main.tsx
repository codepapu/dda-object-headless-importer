import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { App } from '@/app/App';

const ELEMENT_ID = 'object-headless-importer';

class ObjectHeadlessImporterElement extends HTMLElement {
  private root: Root | null = null;

  connectedCallback() {
    if (!this.root) {
      this.root = createRoot(this);
    }

    this.root.render(
      <StrictMode>
        <App />
      </StrictMode>
    );
  }

  disconnectedCallback() {
    this.root?.unmount();
    this.root = null;
  }
}

if (!customElements.get(ELEMENT_ID)) {
  customElements.define(ELEMENT_ID, ObjectHeadlessImporterElement);
}

export {};
