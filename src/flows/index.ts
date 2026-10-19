import type { Flow, Service } from '../types.js';
import { github } from './github.js';
import { netflix } from './netflix.js';

/** Spotify and Disney+ come in week 2, after a live walkthrough of each. */
export const flows: Partial<Record<Service, Flow>> = { netflix, github };

export const LOGIN_URL: Partial<Record<Service, string>> = {
  netflix: 'https://www.netflix.com/login',
  github: 'https://github.com/login',
};
