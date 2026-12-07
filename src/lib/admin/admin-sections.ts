/**
 * THE PAGES OF THE ADMINISTRATION AREA, THE GROUP EACH BELONGS TO, AND THEIR WORDS.
 *
 * ONE table feeds the hub (`/admin`: which rows to draw), the side navigation, the breadcrumb and
 * every page's header. A page's title and its one-line subtitle are the entry's `label()` and
 * `summary()`: the nav, the hub row and the page say the SAME thing, in plain words, because they
 * read the same message. A page that types its own title is a title that drifts (it did: "Gestion
 * des clés" in the nav, "Gestion des clés API" on the page).
 *
 * Shape borrowed from Canari's `frontend/src/lib/admin/adminSections.ts`: entries, groups, a
 * breadcrumb derived from the path. Every entry is for an admin; the server stays the authority.
 */
import {
  Activity,
  BookOpen,
  Database,
  Eye,
  Images,
  Key,
  Landmark,
  ScrollText,
  ShieldCheck,
  Trash2,
  Users,
  type IconComponent,
} from '#lib/icons.ts';
import { m } from '#lib/paraglide/messages.js';

export type AdminGroupKey = 'members' | 'content' | 'access' | 'platform';

export interface AdminEntry {
  key: string;
  /** The admin route; a path below it still belongs to the entry. */
  href: string;
  group: AdminGroupKey;
  /** The name in the nav, on the hub row, in the breadcrumb and as the page title. */
  label: () => string;
  /** The one line under the title, on the hub row and under the page title. */
  summary: () => string;
  icon: IconComponent;
  /** False for a page reached from the navigation's footer, not listed among the sections. */
  inNav?: false;
}

/** Every entry, in the order its group lists them. */
export const ADMIN_ENTRIES: readonly AdminEntry[] = [
  {
    key: 'users',
    href: '/admin/users',
    group: 'members',
    label: () => m.adms_users_label(),
    summary: () => m.adms_users_summary(),
    icon: Users,
  },
  {
    key: 'associations',
    href: '/admin/associations',
    group: 'members',
    label: () => m.adms_assoc_label(),
    summary: () => m.adms_assoc_summary(),
    icon: Landmark,
  },
  {
    key: 'visibilite',
    href: '/admin/visibilite',
    group: 'content',
    label: () => m.adms_visibilite_label(),
    summary: () => m.adms_visibilite_summary(),
    icon: Eye,
  },
  {
    key: 'medias',
    href: '/admin/medias',
    group: 'content',
    label: () => m.adms_medias_label(),
    summary: () => m.adms_medias_summary(),
    icon: Images,
  },
  {
    key: 'corbeille',
    href: '/admin/corbeille',
    group: 'content',
    label: () => m.adms_corbeille_label(),
    summary: () => m.adms_corbeille_summary(),
    icon: Trash2,
  },
  {
    key: 'api-keys',
    href: '/admin/api-keys',
    group: 'access',
    label: () => m.adms_keys_label(),
    summary: () => m.adms_keys_summary(),
    icon: Key,
  },
  {
    key: 'logs',
    href: '/admin/logs',
    group: 'access',
    label: () => m.adms_logs_label(),
    summary: () => m.adms_logs_summary(),
    icon: ScrollText,
  },
  {
    key: 'metrics',
    href: '/admin/metrics',
    group: 'platform',
    label: () => m.adms_metrics_label(),
    summary: () => m.adms_metrics_summary(),
    icon: Activity,
  },
  {
    key: 'database',
    href: '/admin/database',
    group: 'platform',
    label: () => m.adms_database_label(),
    summary: () => m.adms_database_summary(),
    icon: Database,
  },
  {
    key: 'documentation',
    href: '/admin/documentation',
    group: 'platform',
    label: () => m.adms_docs_label(),
    summary: () => m.adms_docs_summary(),
    icon: BookOpen,
    inNav: false,
  },
];

export const ADMIN_GROUPS: readonly {
  key: AdminGroupKey;
  label: () => string;
  icon: IconComponent;
}[] = [
  { key: 'members', label: () => m.adms_group_members(), icon: Users },
  { key: 'content', label: () => m.adms_group_content(), icon: Images },
  { key: 'access', label: () => m.adms_group_access(), icon: ShieldCheck },
  { key: 'platform', label: () => m.adms_group_platform(), icon: Database },
];

/** One step of a path: where it leads, and what it is called (already localized). */
export interface Crumb {
  label: string;
  href: string;
}

/** The entry that owns `path` (the route itself or anything below it), or undefined for the hub. */
export function entryForPath(path: string): AdminEntry | undefined {
  return ADMIN_ENTRIES.find((e) => path === e.href || path.startsWith(`${e.href}/`));
}

/** The entry of a given key; throws on a typo, so a page cannot name an entry that is not here. */
export function adminEntry(key: string): AdminEntry {
  const entry = ADMIN_ENTRIES.find((e) => e.key === key);
  if (!entry) {
    throw new Error(`Unknown admin section: ${key}`);
  }
  return entry;
}

/** The rows of a group, in order. */
export function entriesOf(group: AdminGroupKey): AdminEntry[] {
  return ADMIN_ENTRIES.filter((e) => e.group === group && e.inNav !== false);
}

/**
 * The path above a page: Administration > group > page. The hub is a single crumb; an unknown path
 * under `/admin` (the "Agir en tant que" confirmation) is the hub and the path's own last step is
 * left to the page itself.
 */
export function adminCrumbs(path: string): Crumb[] {
  const root: Crumb = { label: m.adms_hub_label(), href: '/admin' };
  const entry = entryForPath(path);
  if (!entry) {
    return [root];
  }
  const group = ADMIN_GROUPS.find((g) => g.key === entry.group)!;
  return [
    root,
    { label: group.label(), href: `/admin#group-${group.key}` },
    { label: entry.label(), href: entry.href },
  ];
}
