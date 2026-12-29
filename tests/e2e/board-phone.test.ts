// A team's board and a goal's page in every state (0.36), 390 pixels wide, as on a phone, in light and dark: see
// pages.test.ts.
import { boardStates } from '../helpers/board-pages.js';
import { SIZES, everyState, pages } from '../helpers/local-pages.js';

pages(() => everyState(SIZES[1]!, 'the board, a goal and Today', boardStates, ''));
