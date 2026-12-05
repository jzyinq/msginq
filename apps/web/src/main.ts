import { mount } from 'svelte';
import App from './App.svelte';
import './app.css';
import { takeFragment } from './ui/fragment';

// Consume the credential before mounting or initiating any network connection.
const fragment = takeFragment(window.location, window.history);
mount(App, { target: document.getElementById('app')!, props: { fragment } });
