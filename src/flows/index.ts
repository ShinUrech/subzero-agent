import type { Flow, Service } from '../types.js';
import { disney } from './disney.js';
import { github } from './github.js';
import { netflix } from './netflix.js';
import { spotify } from './spotify.js';

/** All four are written from public help pages and are UNVERIFIED until each is checked on a live account. */
export const flows: Record<Service, Flow> = { netflix, github, spotify, disney };

export const LOGIN_URL: Record<Service, string> = {
  netflix: 'https://www.netflix.com/login',
  github: 'https://github.com/login',
  spotify: 'https://accounts.spotify.com/login',
  disney: 'https://www.disneyplus.com/login',
};
