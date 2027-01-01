// What the shell draws (Shell.tsx), as data. Each app builds one: the local page from its store
// (local.ts), MyPi Cloud from its own. Types only, and the words by relative path, so MyPi Cloud's
// copy of this folder needs nothing else.
import type { StateWord } from '../../../../packages/shared/src/words.js';

/** A link: its words, where it leads, and whether it is the page open now. */
export interface ShellLink {
  label: string;
  href: string;
  current?: boolean;
}
/** A project in the rail. Its dot has the colour of its state; without one nothing is going on. */
export interface ShellProject {
  name: string;
  href: string;
  state?: StateWord;
}
/** One of the person's computers, with a dot that says whether it is online. */
export interface ShellComputer extends ShellLink {
  online: boolean;
}
/** The foot of the rail, in this order. Each entry shows only when it is given. */
export interface ShellFooter {
  computers?: ShellComputer[];
  /** The people of your teams, and their MyPis (0.35). Left out for a person in no team. */
  people?: ShellLink;
  team?: ShellLink;
  settings?: ShellLink;
  docs?: ShellLink;
  /** Anything else the app has, such as the server's operator page. */
  other?: ShellLink[];
  account?: ShellLink;
}
/**
 * Which place is open, and which project. A project's own page is in no place: its line in the
 * rail says it. The foot's links say it with their own `current`.
 */
export interface ShellCurrent {
  place?: 'today' | 'work' | 'knowledge';
  /** Inside Work: the board, its runs or its sessions. None of them on the list of runs and sessions. */
  work?: 'board' | 'runs' | 'sessions';
  /** The open project, by its `href`. */
  project?: string;
}
export interface ShellModel {
  /** The π mark and the name beside it ("MyPi" when left out), and where they lead. */
  brand: { href: string; label?: string };
  places: {
    /** Today, and how many things wait for the person there. */
    today: { href: string; needs?: number };
    /**
     * Work: the one list of runs and sessions (`href`; its runs where an app has no such list),
     * and under it the team's board when there is one (0.36), the list with only the runs, and with only the
     * sessions when given. `results`: in place of the board, the team's runs, while its server has no board.
     */
    work: { href?: string; board?: string; results?: string; runs: string; sessions?: string };
    knowledge: { href: string };
    /** The app's own places after these three. */
    more?: ShellLink[];
  };
  /** The projects to list, most recent first. */
  projects: ShellProject[];
  /** Where every project is listed, when `projects` holds only some. */
  allProjects?: string;
  footer: ShellFooter;
  /** What is going on: runs and sessions at work, a lost connection, learning that has no model. */
  chips: {
    running?: number;
    reconnecting?: boolean;
    /** Where to choose a model for learning. */
    noModel?: { href: string };
  };
  current: ShellCurrent;
  /** Opens or closes Ask MyPi. Without it there is no Ask button: no computer can answer there. */
  onAsk?: () => void;
  /** Ask MyPi is open. */
  asking?: boolean;
}
/**
 * What the page around MyPi adds to its shell: `mountMyPi(root, host, { frame })`. MyPi Cloud
 * passes its places, its computers and the account, and where it keeps teams and guides.
 */
export interface ShellFrame {
  /** The brand's name and link (MyPi Cloud: its dashboard). */
  brand?: { label?: string; href: string };
  /** The host's own places, after Today, Work and Knowledge. */
  places?: ShellLink[];
  /** The host's entries at the foot of the rail. */
  footer?: Pick<ShellFooter, 'computers' | 'other' | 'account'>;
  /** Where the host keeps teams. The rail links there, and `#/team` points there too. */
  team?: string;
  /** Where the host keeps the people of your teams (0.35). Left out, this computer's page has them. */
  people?: string;
  /** Where the host keeps the board of your teams (0.36). Left out, this computer's page has it. */
  board?: string;
  /** Where the host keeps your experts, of all your computers (0.39). Left out, this computer's page has them. */
  agents?: string;
  /** Where the host keeps the guides. The rail's Help links there, and `#/help` points there. */
  docs?: string;
}
