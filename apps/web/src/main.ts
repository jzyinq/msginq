import { mount } from 'svelte';
import App from './App.svelte';
import './app.css';
import { createFragmentConsumer, takeFragment } from './ui/fragment';

// Consume the credential before mounting or initiating any network connection.
const consumeFragment = createFragmentConsumer(takeFragment(window.location, window.history));
mount(App, { target: document.getElementById('app')!, props: { consumeFragment } });
