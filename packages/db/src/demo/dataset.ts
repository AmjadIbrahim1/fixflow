import type { DemoOrg } from './support.js';

/**
 * The demo dataset (P14).
 *
 * ## What this is, and what it is not
 *
 * The brief asks for **projects** containing **tasks**, with **departments** and
 * **in-review** states. FixFlow has none of those entities, and the brief's first
 * rule is not to invent tables for them. So the intent is mapped onto the domain
 * that exists, and the mapping is stated here rather than hidden in code:
 *
 * | Brief | FixFlow | Why |
 * | --- | --- | --- |
 * | Organization | `organizations` | A tenant. Direct match. |
 * | Department | — | No table. Not modelled, so not seeded. |
 * | Project | `properties` (+`buildings`, `units`) | The container work is filed against, with a name, code and location. It has **no status, priority, start/due date or progress column** — those are derived from the work inside it. |
 * | Task | `maintenance_requests` | The unit of work: title, description, requester, priority, status, timestamps. |
 * | Sub-task | `work_orders` + `work_order_tasks` | A request can fan out into jobs, each with a checklist. This is where "in progress / blocked / done" really lives. |
 * | Task status `backlog`/`todo` | request `pending` | Same meaning: filed, not yet dispatched. |
 * | Task status `in progress` | request `in_progress`, work order `in_progress` | Direct. |
 * | Task status `in review` | — | Not modelled. A completed job moves the request to `resolved`, which a manager or requester then confirms (`closed`); that two-step is the closest real equivalent and is seeded as such. |
 * | Task status `blocked` | request `waiting_parts` | The product's only true "waiting on something external" state. |
 * | Task status `completed` | request `closed`, work order `completed` | Direct. |
 * | Overdue | SLA instance past `resolution_due_at` | Computed by the SLA engine, not a status. |
 *
 * Attachments are **images only**: `ALLOWED_UPLOAD_TYPES` is
 * `image/png|jpeg|webp` and the server validates magic bytes (edgeCases Q68), so
 * the brief's PDF briefs and CSV reports cannot be attachments at all. Seeding
 * them would produce rows the API refuses to serve.
 *
 * ## Determinism
 *
 * Every id comes from `demoId(org, kind, n)`, so a second run targets the same
 * rows. Dates are derived from one anchor (`anchorDay`) and offsets in days, so the
 * graph is stable for a given anchor while still looking recent. `DEMO_SEED_AT`
 * pins the anchor for tests.
 */

export type RequestStatus =
  | 'pending'
  | 'assigned'
  | 'in_progress'
  | 'waiting_parts'
  | 'resolved'
  | 'closed'
  | 'rejected'
  | 'cancelled';

export type RequestPriority = 'low' | 'medium' | 'high' | 'critical';

export type WorkOrderStatus =
  'assigned' | 'in_progress' | 'waiting_parts' | 'completed' | 'cancelled';

/** A person in the tenant. `role` is a system role key, or `auditor` for the custom role. */
export interface DemoMemberSpec {
  key: string;
  email: string;
  name: string;
  locale: 'ar' | 'en';
  role: 'org_admin' | 'manager' | 'technician' | 'employee' | 'resident' | 'auditor';
}

export interface DemoCommentSpec {
  /** Member key of the author. */
  author: string;
  body: string;
  /** Staff-only note (edgeCases Q24). */
  internal?: boolean;
  /** Hours after the request was created. */
  afterHours: number;
}

export interface DemoChecklistItem {
  label: string;
  done: boolean;
}

export interface DemoWorkOrderSpec {
  title: string;
  status: WorkOrderStatus;
  /** Member key of the lead. */
  lead: string;
  helper?: string;
  scheduledInDays?: number;
  startedDaysAgo?: number;
  completedDaysAgo?: number;
  /** Left null so the reminder sweep sees "never acknowledged". */
  responded?: boolean;
  checklist: DemoChecklistItem[];
  log?: { author: string; minutes: number; note: string };
}

export interface DemoAttachmentSpec {
  /** Real file name, extension included. Images only. */
  fileName: string;
  /** Drawn into the PNG so two images are not identical bytes. */
  label: string;
}

export interface DemoRequestSpec {
  title: string;
  description: string;
  category: string;
  priority: RequestPriority;
  status: RequestStatus;
  /** Member key of the requester. */
  requester: string;
  /** Days before the anchor. */
  createdDaysAgo: number;
  unitIndex?: number;
  workOrder?: DemoWorkOrderSpec;
  comments?: DemoCommentSpec[];
  attachments?: DemoAttachmentSpec[];
  /** Set for `rejected` / `cancelled`, which the schema requires a reason for. */
  reason?: string;
  resolvedDaysAgo?: number;
  closedDaysAgo?: number;
}

export interface DemoPropertySpec {
  name: string;
  code: string;
  address: string;
  city: string;
  building: { name: string; floors: number };
  units: { label: string; floor: number }[];
  requests: DemoRequestSpec[];
}

export interface DemoCategorySpec {
  key: string;
  nameAr: string;
  nameEn: string;
  defaultPriority: RequestPriority;
}

export interface DemoOrgDefinition {
  org: DemoOrg;
  name: string;
  timezone: string;
  members: DemoMemberSpec[];
  categories: DemoCategorySpec[];
  properties: DemoPropertySpec[];
}

// ---------------------------------------------------------------------------
// Shared vocabulary
// ---------------------------------------------------------------------------

const CATEGORIES_FACILITIES: DemoCategorySpec[] = [
  { key: 'hvac', nameAr: 'تكييف وتهوية', nameEn: 'HVAC', defaultPriority: 'medium' },
  { key: 'electrical', nameAr: 'أعمال كهربائية', nameEn: 'Electrical', defaultPriority: 'high' },
  { key: 'plumbing', nameAr: 'سباكة', nameEn: 'Plumbing', defaultPriority: 'high' },
  { key: 'joinery', nameAr: 'نجارة وأثاث', nameEn: 'Joinery & Furniture', defaultPriority: 'low' },
  { key: 'it-network', nameAr: 'شبكات وتقنية', nameEn: 'Network & IT', defaultPriority: 'medium' },
  { key: 'safety', nameAr: 'سلامة', nameEn: 'Safety', defaultPriority: 'critical' },
  { key: 'cleaning', nameAr: 'نظافة', nameEn: 'Cleaning', defaultPriority: 'low' },
];

const ACRONYMS: [string, string][] = [
  ['HVAC', 'hvac'],
  ['AC', 'hvac'],
  ['Air', 'hvac'],
  ['temperature', 'hvac'],
  ['Heating', 'hvac'],
  ['heating', 'hvac'],
  ['WiFi', 'it-network'],
  ['Network', 'it-network'],
  ['network', 'it-network'],
  ['Badge', 'it-network'],
  ['keycard', 'it-network'],
  ['HDMI', 'it-network'],
  ['Projector', 'it-network'],
  ['TV', 'it-network'],
  ['CCTV', 'it-network'],
  ['NAS', 'it-network'],
  ['KVM', 'it-network'],
  ['Lighting', 'electrical'],
  ['ights', 'electrical'],
  ['light', 'electrical'],
  ['socket', 'electrical'],
  ['power', 'electrical'],
  ['UPS', 'electrical'],
  ['Generator', 'electrical'],
  ['electrical', 'electrical'],
  ['Fire', 'safety'],
  ['fire', 'safety'],
  ['Emergency', 'safety'],
  ['extinguisher', 'safety'],
  ['interlock', 'safety'],
  ['Leaking', 'plumbing'],
  ['leak', 'plumbing'],
  ['sink', 'plumbing'],
  ['flush', 'plumbing'],
  ['water', 'plumbing'],
  ['dripping', 'plumbing'],
  ['Condensation', 'plumbing'],
  ['stain', 'cleaning'],
  ['Carpet', 'cleaning'],
  ['Cleaning', 'cleaning'],
  ['residue', 'cleaning'],
  ['chair', 'joinery'],
  ['Chair', 'joinery'],
  ['door', 'joinery'],
  ['Door', 'joinery'],
  ['blind', 'joinery'],
  ['curtain', 'joinery'],
  ['sofa', 'joinery'],
  ['Sofa', 'joinery'],
  ['skirting', 'joinery'],
  ['panel', 'joinery'],
  ['panel', 'joinery'],
];

/** Picks the category a title actually belongs to, rather than a random one. */
function categoryFor(title: string): string {
  for (const [needle, key] of ACRONYMS) {
    if (title.includes(needle)) return key;
  }
  return 'hvac';
}

// ---------------------------------------------------------------------------
// Acme Technology Solutions
// ---------------------------------------------------------------------------

const ACME_MEMBERS: DemoMemberSpec[] = [
  {
    key: 'admin',
    email: 'owner@acme.example.com',
    name: 'Nour El-Sayed',
    locale: 'en',
    role: 'org_admin',
  },
  { key: 'pm', email: 'pm@acme.example.com', name: 'Karim Mostafa', locale: 'en', role: 'manager' },
  {
    key: 'lead1',
    email: 'lead.facilities@acme.example.com',
    name: 'Salma Adel',
    locale: 'ar',
    role: 'technician',
  },
  {
    key: 'lead2',
    email: 'lead.infrastructure@acme.example.com',
    name: 'Youssef Hany',
    locale: 'en',
    role: 'technician',
  },
  {
    key: 'emp1',
    email: 'employee1@acme.example.com',
    name: 'Dina Farouk',
    locale: 'en',
    role: 'employee',
  },
  {
    key: 'emp2',
    email: 'employee2@acme.example.com',
    name: 'Omar Tarek',
    locale: 'en',
    role: 'employee',
  },
  {
    key: 'emp3',
    email: 'employee3@acme.example.com',
    name: 'Mariam Nabil',
    locale: 'ar',
    role: 'employee',
  },
  {
    key: 'emp4',
    email: 'employee4@acme.example.com',
    name: 'Hassan Ibrahim',
    locale: 'en',
    role: 'employee',
  },
  {
    key: 'auditor',
    email: 'auditor@acme.example.com',
    name: 'Laila Zaki',
    locale: 'en',
    role: 'auditor',
  },
];

const HORIZON_MEMBERS: DemoMemberSpec[] = [
  {
    key: 'admin',
    email: 'owner@horizon.example.com',
    name: 'Farida Kamal',
    locale: 'en',
    role: 'org_admin',
  },
  {
    key: 'pm',
    email: 'pm@horizon.example.com',
    name: 'Tamer Ashraf',
    locale: 'ar',
    role: 'manager',
  },
  {
    key: 'lead1',
    email: 'lead.studio@horizon.example.com',
    name: 'Rana Shawky',
    locale: 'en',
    role: 'technician',
  },
  {
    key: 'lead2',
    email: 'lead.production@horizon.example.com',
    name: 'Bassem Yassin',
    locale: 'en',
    role: 'technician',
  },
  {
    key: 'emp1',
    email: 'employee1@horizon.example.com',
    name: 'Yara Fathy',
    locale: 'en',
    role: 'employee',
  },
  {
    key: 'emp2',
    email: 'employee2@horizon.example.com',
    name: 'Ziad Ayman',
    locale: 'en',
    role: 'employee',
  },
  {
    key: 'emp3',
    email: 'employee3@horizon.example.com',
    name: 'Hala Gamal',
    locale: 'ar',
    role: 'employee',
  },
  {
    key: 'emp4',
    email: 'employee4@horizon.example.com',
    name: 'Adam Sherif',
    locale: 'en',
    role: 'employee',
  },
  {
    key: 'auditor',
    email: 'auditor@horizon.example.com',
    name: 'Nadine Fouad',
    locale: 'en',
    role: 'auditor',
  },
];

/** The property a request list belongs to, so the seed can assign categories. */
function withCategories(
  property: DemoPropertySpec,
  categories: DemoCategorySpec[],
): DemoPropertySpec {
  const known = new Set(categories.map((c) => c.key));
  return {
    ...property,
    requests: property.requests.map((request) => ({
      ...request,
      category: known.has(request.category) ? request.category : categoryFor(request.title),
    })),
  };
}

const ACME_PROPERTIES: DemoPropertySpec[] = [
  {
    name: 'Acme HQ',
    code: 'ACME-HQ',
    address: '14 El-Tahrir Street, Downtown',
    city: 'Cairo',
    building: { name: 'Main Tower', floors: 12 },
    units: [
      { label: 'Floor 3 — Engineering', floor: 3 },
      { label: 'Floor 4 — Product', floor: 4 },
      { label: 'Floor 5 — Quality Assurance', floor: 5 },
    ],
    requests: [
      {
        title: 'Water cooler leaking into the Engineering kitchen floor',
        description:
          'The cooler on floor 3 keeps a puddle under the tap overnight; two people slipped this morning. The tray is full and does not drain.',
        category: 'plumbing',
        priority: 'high',
        status: 'in_progress',
        requester: 'emp1',
        createdDaysAgo: 3,
        unitIndex: 0,
        workOrder: {
          title: 'Replace the cooler drain tray and tighten the inlet',
          status: 'in_progress',
          lead: 'lead1',
          startedDaysAgo: 4,
          checklist: [
            { label: 'Isolate the water supply to the cooler', done: true },
            { label: 'Remove and inspect the drain tray', done: true },
            { label: 'Fit a new tray and test for leaks', done: false },
          ],
          log: {
            author: 'lead1',
            minutes: 40,
            note: 'Tray cracked at the seam; replacement ordered from stores.',
          },
        },
        comments: [
          {
            author: 'lead1',
            body: 'Isolated the supply and dried the floor. The tray has a hairline crack.',
            afterHours: 2,
          },
          { author: 'emp1', body: 'Thanks — we put a warning cone there for now.', afterHours: 3 },
        ],
        attachments: [{ fileName: 'cooler-leak-floor3.png', label: 'acme-hq-cooler-leak' }],
      },
      {
        title: 'Lights above the QA pod flicker whenever the AC starts',
        description:
          'Three ceiling panels strobe for a second each time the compressor kicks in. Suspected shared circuit with the AC unit.',
        category: 'electrical',
        priority: 'medium',
        status: 'assigned',
        requester: 'emp3',
        createdDaysAgo: 2,
        unitIndex: 2,
        workOrder: {
          title: 'Trace the QA lighting circuit and separate it from the AC feed',
          status: 'assigned',
          lead: 'lead2',
          scheduledInDays: 1,
          checklist: [
            { label: 'Measure load on the shared circuit', done: false },
            { label: 'Move lighting to its own breaker', done: false },
            { label: 'Re-test with the compressor cycling', done: false },
          ],
        },
        comments: [
          {
            author: 'lead2',
            internal: true,
            body: 'The lighting and AC share breaker 14. Needs a spare way in the board — check with facilities before ordering cable.',
            afterHours: 5,
          },
        ],
      },
      {
        title: 'Meeting room AC not cooling during the all-hands',
        description:
          'Room 4B reached 29°C with 40 people inside. The unit runs but only moves warm air.',
        category: 'hvac',
        priority: 'high',
        status: 'waiting_parts',
        requester: 'pm',
        createdDaysAgo: 6,
        unitIndex: 1,
        workOrder: {
          title: 'Service the 4B split unit and recharge refrigerant',
          status: 'waiting_parts',
          lead: 'lead1',
          startedDaysAgo: 6,
          checklist: [
            { label: 'Clean the filters and coil', done: true },
            { label: 'Pressure-test the circuit', done: true },
            { label: 'Recharge refrigerant (part on order)', done: false },
          ],
          log: {
            author: 'lead1',
            minutes: 55,
            note: 'Circuit holds pressure; gas is low. R410A ordered.',
          },
        },
        comments: [
          {
            author: 'pm',
            body: 'We have an all-hands again on Sunday — can we get a temporary unit?',
            afterHours: 24,
          },
          {
            author: 'lead1',
            body: 'Portable unit placed in the room until the gas arrives.',
            afterHours: 30,
          },
        ],
      },
      {
        title: 'Badge reader on floor 3 rejects every card',
        description:
          'The reader beeps red for all staff since yesterday afternoon. The door can be opened from inside only.',
        category: 'it-network',
        priority: 'critical',
        status: 'resolved',
        requester: 'emp2',
        createdDaysAgo: 9,
        unitIndex: 0,
        resolvedDaysAgo: 8,
        workOrder: {
          title: 'Replace the floor 3 badge reader',
          status: 'completed',
          lead: 'lead2',
          startedDaysAgo: 9,
          completedDaysAgo: 8,
          checklist: [
            { label: 'Confirm the controller is reachable', done: true },
            { label: 'Swap the reader', done: true },
            { label: 'Enrol and test three cards', done: true },
          ],
          log: {
            author: 'lead2',
            minutes: 70,
            note: 'Reader firmware was corrupt; swapped with a spare from the DC store.',
          },
        },
        comments: [
          {
            author: 'lead2',
            body: 'Reader replaced and three cards tested at the door.',
            afterHours: 20,
          },
          { author: 'emp2', body: 'Working for me and for the QA team. Thanks.', afterHours: 26 },
        ],
        attachments: [{ fileName: 'badge-reader-replacement.png', label: 'acme-hq-reader' }],
      },
      {
        title: 'Chair in the Product area has a collapsed gas lift',
        description: 'The seat drops to the lowest position on its own. Taken out of use.',
        category: 'joinery',
        priority: 'low',
        status: 'closed',
        requester: 'emp1',
        createdDaysAgo: 16,
        unitIndex: 1,
        closedDaysAgo: 12,
        resolvedDaysAgo: 14,
        workOrder: {
          title: 'Swap the failed chair for a spare from stores',
          status: 'completed',
          lead: 'lead1',
          startedDaysAgo: 15,
          completedDaysAgo: 14,
          checklist: [
            { label: 'Collect a spare chair from stores', done: true },
            { label: 'Return the failed chair for disposal', done: true },
          ],
        },
      },
      {
        title: 'Coffee machine needs descaling',
        description:
          'The machine reports a descale cycle and the flow has slowed noticeably over two weeks.',
        category: 'cleaning',
        priority: 'low',
        status: 'pending',
        requester: 'emp4',
        createdDaysAgo: 1,
        unitIndex: 3,
      },
      {
        title: 'WiFi dead zone along the east windows',
        description:
          'Calls drop when walking along the east side of floor 3. Strong signal in the middle, none at the glass.',
        category: 'it-network',
        priority: 'medium',
        status: 'assigned',
        requester: 'emp3',
        createdDaysAgo: 4,
        unitIndex: 0,
        workOrder: {
          title: 'Survey coverage on floor 3 and add an access point',
          status: 'assigned',
          lead: 'lead2',
          scheduledInDays: 2,
          checklist: [
            { label: 'Walk the floor with the survey tool', done: false },
            { label: 'Mount a new AP near the east wall', done: false },
            { label: 'Verify roaming between APs', done: false },
          ],
        },
      },
      {
        title: 'Fire door on the stairwell slams hard enough to shake the frame',
        description: 'The closer has lost its damping. Loud enough to disturb meetings on floor 3.',
        category: 'safety',
        priority: 'medium',
        status: 'resolved',
        requester: 'emp4',
        createdDaysAgo: 11,
        unitIndex: 0,
        resolvedDaysAgo: 10,
        workOrder: {
          title: 'Adjust or replace the stairwell door closer',
          status: 'completed',
          lead: 'lead1',
          startedDaysAgo: 11,
          completedDaysAgo: 10,
          checklist: [
            { label: 'Adjust the closing speed', done: true },
            { label: 'Confirm it latches from the stair side', done: true },
          ],
        },
        comments: [
          {
            author: 'lead1',
            body: 'Closer adjusted and the latch re-tested; still closes flush.',
            afterHours: 18,
          },
        ],
      },
      {
        title: 'Carpet stain near the lift lobby',
        description:
          'A dark stain about 40cm across, probably from the plant trolley last week. Needs a deep clean.',
        category: 'cleaning',
        priority: 'low',
        status: 'rejected',
        requester: 'emp1',
        createdDaysAgo: 7,
        unitIndex: 0,
        reason: 'covered_by_scheduled_cleaning',
        comments: [
          {
            author: 'pm',
            body: 'The lobby is deep-cleaned every Thursday, so this will be picked up then rather than as a separate job.',
            afterHours: 6,
          },
        ],
      },
      {
        title: 'Projector HDMI port broken in Room 4B',
        description:
          'The port has play and drops the signal when the cable moves. DisplayPort works.',
        category: 'it-network',
        priority: 'medium',
        status: 'cancelled',
        requester: 'pm',
        createdDaysAgo: 13,
        unitIndex: 1,
        reason: 'room_decommissioned_for_refit',
        comments: [
          {
            author: 'pm',
            body: 'Room 4B is being refitted next month, so we will fix this as part of that work.',
            afterHours: 40,
          },
        ],
      },
    ],
  },
  {
    name: 'Acme R&D Lab',
    code: 'ACME-LAB',
    address: '8 Industrial Zone, 6th of October',
    city: 'Giza',
    building: { name: 'Lab Block', floors: 3 },
    units: [
      { label: 'Bench Bay 1', floor: 1 },
      { label: 'Bench Bay 2', floor: 1 },
      { label: 'Prototype Room', floor: 2 },
    ],
    requests: [
      {
        title: 'Fume hood extraction is weak on bench 2',
        description:
          'A smoke pencil is pulled towards the operator instead of the hood. Work on bench 2 has been stopped.',
        category: 'safety',
        priority: 'critical',
        status: 'in_progress',
        requester: 'emp2',
        createdDaysAgo: 2,
        unitIndex: 1,
        workOrder: {
          title: 'Test and rebalance the bench 2 extraction',
          status: 'in_progress',
          lead: 'lead2',
          startedDaysAgo: 2,
          checklist: [
            { label: 'Measure face velocity with the hood open', done: true },
            { label: 'Inspect the duct for a blockage', done: false },
            { label: 'Rebalance and re-measure', done: false },
          ],
          log: {
            author: 'lead2',
            minutes: 65,
            note: 'Face velocity 0.32 m/s against a 0.5 target. Suspect a partial duct block.',
          },
        },
        comments: [
          {
            author: 'lead2',
            internal: true,
            body: 'Bench 2 is taped off until the duct is cleared. Do not reopen it on a verbal okay.',
            afterHours: 1,
          },
          {
            author: 'emp2',
            body: 'Understood, we moved the current experiment to bench 1.',
            afterHours: 2,
          },
        ],
        attachments: [{ fileName: 'hood-face-velocity.png', label: 'acme-lab-hood' }],
      },
      {
        title: 'Server rack in the prototype room is overheating',
        description:
          'Inlet temperature reported at 32°C for two days. Two compute nodes have throttled.',
        category: 'hvac',
        priority: 'high',
        status: 'assigned',
        requester: 'emp4',
        createdDaysAgo: 1,
        unitIndex: 2,
        workOrder: {
          title: 'Add cooling capacity to the prototype room rack',
          status: 'assigned',
          lead: 'lead2',
          scheduledInDays: 1,
          checklist: [
            { label: 'Log the inlet and outlet temperatures', done: false },
            { label: 'Install the portable AC and duct it', done: false },
            { label: 'Re-check node temperatures under load', done: false },
          ],
        },
      },
      {
        title: 'ESD floor mat lifting at the seam between benches',
        description:
          'A 20cm section has curled up and is a trip hazard. Continuity to earth still measures fine.',
        category: 'safety',
        priority: 'medium',
        status: 'resolved',
        requester: 'emp3',
        createdDaysAgo: 8,
        unitIndex: 0,
        resolvedDaysAgo: 6,
        workOrder: {
          title: 'Re-lay the ESD mat and re-test the earth bond',
          status: 'completed',
          lead: 'lead1',
          startedDaysAgo: 7,
          completedDaysAgo: 6,
          checklist: [
            { label: 'Lift and clean the seam', done: true },
            { label: 'Re-lay with conductive adhesive', done: true },
            { label: 'Measure resistance to earth', done: true },
          ],
          log: {
            author: 'lead1',
            minutes: 50,
            note: 'Resistance 0.8 ohm to earth point; within spec.',
          },
        },
      },
      {
        title: 'Compressed air line leaking at the regulator',
        description:
          'Audible hiss from the regulator body; the compressor cycles far more often than it should.',
        category: 'plumbing',
        priority: 'high',
        status: 'in_progress',
        requester: 'emp2',
        createdDaysAgo: 5,
        unitIndex: 1,
        workOrder: {
          title: 'Replace the compressed air regulator',
          status: 'in_progress',
          lead: 'lead1',
          startedDaysAgo: 5,
          checklist: [
            { label: 'Isolate the air line', done: true },
            { label: 'Swap the regulator', done: false },
            { label: 'Leak-test at working pressure', done: false },
          ],
        },
      },
      {
        title: 'Emergency shower blocked by a pallet',
        description:
          'A delivery pallet was left in front of the eyewash and shower station for two days.',
        category: 'safety',
        priority: 'critical',
        status: 'closed',
        requester: 'pm',
        createdDaysAgo: 4,
        unitIndex: 0,
        resolvedDaysAgo: 3,
        closedDaysAgo: 2,
        workOrder: {
          title: 'Clear the shower access and mark the keep-clear zone',
          status: 'completed',
          lead: 'lead1',
          startedDaysAgo: 4,
          completedDaysAgo: 3,
          checklist: [
            { label: 'Move the pallet to the delivery bay', done: true },
            { label: 'Paint the keep-clear floor marking', done: true },
            { label: 'Brief the lab team', done: true },
          ],
        },
        comments: [
          {
            author: 'pm',
            body: 'Painted the keep-clear zone and told the delivery contractor where to leave pallets.',
            afterHours: 20,
          },
        ],
        attachments: [{ fileName: 'keep-clear-zone.png', label: 'acme-lab-keepclear' }],
      },
      {
        title: 'Lab door interlock not engaging',
        description: 'The door opens while the laser is armed. Interlock light stays green.',
        category: 'safety',
        priority: 'critical',
        status: 'pending',
        requester: 'emp4',
        createdDaysAgo: 0,
        unitIndex: 2,
        attachments: [{ fileName: 'interlock-warning.png', label: 'acme-lab-interlock' }],
      },
      {
        title: 'Soldering fume filter needs replacement',
        description:
          'The filter indicator has been red for a week and the smell carries across the bench.',
        category: 'safety',
        priority: 'medium',
        status: 'waiting_parts',
        requester: 'emp3',
        createdDaysAgo: 10,
        unitIndex: 0,
        workOrder: {
          title: 'Replace the soldering fume filter cartridge',
          status: 'waiting_parts',
          lead: 'lead2',
          startedDaysAgo: 10,
          checklist: [
            { label: 'Order the correct cartridge', done: true },
            { label: 'Swap the cartridge', done: false },
          ],
        },
      },
      {
        title: 'Under-bench power strip has no power',
        description:
          'Nothing on bench 3 strip works; the breaker is not tripped and the neighbouring strip is fine.',
        category: 'electrical',
        priority: 'medium',
        status: 'assigned',
        requester: 'emp2',
        createdDaysAgo: 3,
        unitIndex: 2,
        workOrder: {
          title: 'Test and replace the bench 3 power strip',
          status: 'assigned',
          lead: 'lead1',
          scheduledInDays: 1,
          checklist: [
            { label: 'Test the outlet the strip is plugged into', done: false },
            { label: 'Replace the strip', done: false },
          ],
        },
      },
      {
        title: 'Ceiling leak above bench 4 after rain',
        description: 'A drip lands on the bench whenever it rains hard. Bucket placed underneath.',
        category: 'plumbing',
        priority: 'high',
        status: 'pending',
        requester: 'emp1',
        createdDaysAgo: 1,
        unitIndex: 1,
      },
      {
        title: 'Vibration from the chiller next door',
        description:
          'A low hum vibrates through the floor of the prototype room and shows up on sensitive measurements.',
        category: 'hvac',
        priority: 'low',
        status: 'pending',
        requester: 'emp3',
        createdDaysAgo: 5,
        unitIndex: 2,
      },
    ],
  },
  {
    name: 'Acme Data Center',
    code: 'ACME-DC',
    address: '22 Smart Village, Building B4',
    city: 'Giza',
    building: { name: 'DC Hall', floors: 2 },
    units: [
      { label: 'Row A', floor: 1 },
      { label: 'Row B', floor: 1 },
      { label: 'Power Room', floor: 2 },
    ],
    requests: [
      {
        title: 'Cold aisle temperature above threshold in Row A',
        description:
          'Sensors report 27°C in the cold aisle for six hours. Three racks are above their inlet spec.',
        category: 'hvac',
        priority: 'critical',
        status: 'in_progress',
        requester: 'lead2',
        createdDaysAgo: 1,
        unitIndex: 0,
        workOrder: {
          title: 'Restore cold aisle temperature in Row A',
          status: 'in_progress',
          lead: 'lead2',
          startedDaysAgo: 1,
          checklist: [
            { label: 'Check CRAC unit 2 status', done: true },
            { label: 'Verify blanking panels in Row A', done: true },
            { label: 'Replace the failed CRAC fan', done: false },
          ],
          log: {
            author: 'lead2',
            minutes: 90,
            note: 'CRAC 2 fan failed; running on one unit with temporary airflow changes.',
          },
        },
        comments: [
          {
            author: 'lead2',
            body: 'CRAC 2 is on one fan. Temperature stable at 25°C with the aisle doors closed.',
            afterHours: 3,
          },
          {
            author: 'pm',
            internal: true,
            body: 'Flag to the customer if we cannot get the fan today — this is inside the SLA window.',
            afterHours: 4,
          },
        ],
        attachments: [{ fileName: 'cold-aisle-temps.png', label: 'acme-dc-temps' }],
      },
      {
        title: 'UPS battery warning on the second string',
        description:
          'The UPS reports a battery string fault; runtime estimate dropped from 12 to 7 minutes.',
        category: 'electrical',
        priority: 'critical',
        status: 'assigned',
        requester: 'lead1',
        createdDaysAgo: 2,
        unitIndex: 2,
        workOrder: {
          title: 'Test and replace the UPS battery string 2',
          status: 'assigned',
          lead: 'lead1',
          scheduledInDays: 1,
          checklist: [
            { label: 'Run a battery self-test', done: false },
            { label: 'Replace the failed block', done: false },
            { label: 'Record the new runtime estimate', done: false },
          ],
        },
      },
      {
        title: 'Rack door sensor reporting a false open',
        description: 'Rack A14 raises an open-door alarm several times a day with the door closed.',
        category: 'it-network',
        priority: 'low',
        status: 'resolved',
        requester: 'lead2',
        createdDaysAgo: 12,
        unitIndex: 0,
        resolvedDaysAgo: 11,
        workOrder: {
          title: 'Replace the A14 door sensor',
          status: 'completed',
          lead: 'lead2',
          startedDaysAgo: 12,
          completedDaysAgo: 11,
          checklist: [
            { label: 'Confirm the sensor is the fault', done: true },
            { label: 'Swap the sensor', done: true },
          ],
        },
      },
      {
        title: 'Water detected under the raised floor in Row B',
        description:
          'The leak-detection rope reports moisture near tile B22. No water visible on the surface.',
        category: 'plumbing',
        priority: 'critical',
        status: 'resolved',
        requester: 'lead2',
        createdDaysAgo: 6,
        unitIndex: 1,
        resolvedDaysAgo: 5,
        workOrder: {
          title: 'Locate and stop the leak under Row B',
          status: 'completed',
          lead: 'lead1',
          startedDaysAgo: 6,
          completedDaysAgo: 5,
          checklist: [
            { label: 'Lift tiles around B22', done: true },
            { label: 'Trace the source', done: true },
            { label: 'Repair and dry the void', done: true },
          ],
          log: {
            author: 'lead1',
            minutes: 120,
            note: 'Condensate drain from CRAC 1 was disconnected, water tracked along the tray.',
          },
        },
        comments: [
          {
            author: 'lead1',
            body: 'Drain reconnected and the void dried. Rope sensor reads dry again.',
            afterHours: 8,
          },
        ],
        attachments: [
          { fileName: 'row-b-underfloor.png', label: 'acme-dc-rowb' },
          { fileName: 'crac-drain-repair.png', label: 'acme-dc-drain' },
        ],
      },
      {
        title: 'Generator weekly test failed to start',
        description:
          'The Tuesday test ran for 40 seconds then shut down with a low oil pressure alarm.',
        category: 'electrical',
        priority: 'high',
        status: 'waiting_parts',
        requester: 'lead1',
        createdDaysAgo: 4,
        unitIndex: 2,
        workOrder: {
          title: 'Service the generator and replace the oil pressure sensor',
          status: 'waiting_parts',
          lead: 'lead1',
          startedDaysAgo: 4,
          checklist: [
            { label: 'Check oil level and pressure manually', done: true },
            { label: 'Replace the pressure sensor', done: false },
            { label: 'Re-run the weekly test', done: false },
          ],
        },
      },
      {
        title: 'Cable tray sagging above Row B',
        description:
          'A tray support has pulled out of the ceiling; the tray is visibly bowed over two metres.',
        category: 'safety',
        priority: 'high',
        status: 'pending',
        requester: 'lead2',
        createdDaysAgo: 2,
        unitIndex: 1,
      },
      {
        title: 'CCTV camera 6 offline',
        description:
          'Camera 6 has been unreachable for three days. The rest of the hall is covered.',
        category: 'it-network',
        priority: 'medium',
        status: 'assigned',
        requester: 'pm',
        createdDaysAgo: 3,
        unitIndex: 0,
        workOrder: {
          title: 'Restore camera 6',
          status: 'assigned',
          lead: 'lead2',
          scheduledInDays: 2,
          checklist: [
            { label: 'Check the PoE port', done: false },
            { label: 'Test the camera on a bench port', done: false },
          ],
        },
      },
      {
        title: 'Humidity drifting in the hot aisle',
        description: 'Relative humidity has been below 30% for a week, above the recommended band.',
        category: 'hvac',
        priority: 'medium',
        status: 'in_progress',
        requester: 'lead1',
        createdDaysAgo: 7,
        unitIndex: 1,
        workOrder: {
          title: 'Bring hot aisle humidity back into band',
          status: 'in_progress',
          lead: 'lead1',
          startedDaysAgo: 7,
          checklist: [
            { label: 'Calibrate the humidity sensor', done: true },
            { label: 'Adjust CRAC humidifier setpoint', done: false },
          ],
        },
      },
      {
        title: 'Access log shows an unauthorised door open',
        description: 'The Row B door was held open for 90 seconds outside the maintenance window.',
        category: 'safety',
        priority: 'high',
        status: 'closed',
        requester: 'admin',
        createdDaysAgo: 15,
        unitIndex: 1,
        resolvedDaysAgo: 14,
        closedDaysAgo: 13,
        workOrder: {
          title: 'Investigate the out-of-hours door event',
          status: 'completed',
          lead: 'lead2',
          startedDaysAgo: 15,
          completedDaysAgo: 14,
          checklist: [
            { label: 'Pull the badge log for the door', done: true },
            { label: 'Interview the on-call engineer', done: true },
            { label: 'Record the finding', done: true },
          ],
          log: {
            author: 'lead2',
            minutes: 35,
            note: 'Cleaning contractor propped the door; briefed their supervisor.',
          },
        },
      },
      {
        title: 'Fire suppression pressure below spec',
        description: 'The clean-agent cylinder reads 12% below the design pressure on the gauge.',
        category: 'safety',
        priority: 'critical',
        status: 'pending',
        requester: 'admin',
        createdDaysAgo: 0,
        unitIndex: 0,
      },
    ],
  },
  {
    name: 'Acme Cairo Branch',
    code: 'ACME-CAI',
    address: '5 Nile Corniche, Maadi',
    city: 'Cairo',
    building: { name: 'Branch Office', floors: 4 },
    units: [
      { label: 'Reception', floor: 1 },
      { label: 'Open Office', floor: 2 },
      { label: 'Meeting Rooms', floor: 3 },
    ],
    requests: [
      {
        title: 'Automatic entrance door does not sense people',
        description:
          'The door only opens with the button. Visitors have walked into the glass twice.',
        category: 'it-network',
        priority: 'high',
        status: 'in_progress',
        requester: 'emp1',
        createdDaysAgo: 2,
        unitIndex: 0,
        workOrder: {
          title: 'Recalibrate the entrance door sensor',
          status: 'in_progress',
          lead: 'lead1',
          startedDaysAgo: 2,
          checklist: [
            { label: 'Test the sensor field', done: true },
            { label: 'Replace the sensor head', done: false },
          ],
        },
      },
      {
        title: 'Reception AC dripping onto the counter',
        description: 'Water runs down the wall and pools on the reception desk by mid-afternoon.',
        category: 'hvac',
        priority: 'high',
        status: 'waiting_parts',
        requester: 'emp3',
        createdDaysAgo: 5,
        unitIndex: 0,
        workOrder: {
          title: 'Clear the blocked condensate drain on the reception unit',
          status: 'waiting_parts',
          lead: 'lead1',
          startedDaysAgo: 5,
          checklist: [
            { label: 'Clear the drain line', done: true },
            { label: 'Fit a new drain pump', done: false },
          ],
        },
        attachments: [{ fileName: 'reception-ceiling-stain.png', label: 'acme-cai-stain' }],
      },
      {
        title: 'Only two power sockets in the hot-desk area',
        description: 'Twelve hot desks share two sockets, so people daisy-chain extension leads.',
        category: 'electrical',
        priority: 'medium',
        status: 'assigned',
        requester: 'emp2',
        createdDaysAgo: 3,
        unitIndex: 1,
        workOrder: {
          title: 'Add floor boxes to the hot-desk area',
          status: 'assigned',
          lead: 'lead2',
          scheduledInDays: 3,
          checklist: [
            { label: 'Plan the floor box positions', done: false },
            { label: 'Install two floor boxes', done: false },
          ],
        },
      },
      {
        title: 'Meeting room whiteboard light burnt out',
        description: 'The dedicated light over the whiteboard has been out for a week.',
        category: 'electrical',
        priority: 'low',
        status: 'closed',
        requester: 'emp4',
        createdDaysAgo: 18,
        unitIndex: 2,
        resolvedDaysAgo: 17,
        closedDaysAgo: 16,
        workOrder: {
          title: 'Replace the whiteboard light fitting',
          status: 'completed',
          lead: 'lead1',
          startedDaysAgo: 18,
          completedDaysAgo: 17,
          checklist: [{ label: 'Replace the fitting', done: true }],
        },
      },
      {
        title: 'Kitchen sink drains very slowly',
        description: 'Water stands for a few minutes after use. No smell yet.',
        category: 'plumbing',
        priority: 'medium',
        status: 'resolved',
        requester: 'emp1',
        createdDaysAgo: 9,
        unitIndex: 1,
        resolvedDaysAgo: 7,
        workOrder: {
          title: 'Clear the kitchen sink trap',
          status: 'completed',
          lead: 'lead1',
          startedDaysAgo: 8,
          completedDaysAgo: 7,
          checklist: [
            { label: 'Clear the trap', done: true },
            { label: 'Run hot water and confirm flow', done: true },
          ],
        },
      },
      {
        title: 'Toilet flush valve running continuously',
        description: 'The cistern refills every few minutes in the ground floor washroom.',
        category: 'plumbing',
        priority: 'medium',
        status: 'assigned',
        requester: 'emp3',
        createdDaysAgo: 1,
        unitIndex: 0,
        workOrder: {
          title: 'Replace the flush valve washer',
          status: 'assigned',
          lead: 'lead1',
          scheduledInDays: 1,
          checklist: [{ label: 'Replace the valve and test', done: false }],
        },
      },
      {
        title: 'Window blind cord snapped on the east side',
        description:
          'The blind is stuck halfway and cannot be raised, blocking the view from desk 12.',
        category: 'joinery',
        priority: 'low',
        status: 'pending',
        requester: 'emp4',
        createdDaysAgo: 6,
        unitIndex: 1,
      },
      {
        title: 'Visitor sign-in tablet is not charging',
        description: 'The tablet dies by 11am every day and reception has to use paper.',
        category: 'it-network',
        priority: 'medium',
        status: 'resolved',
        requester: 'emp2',
        createdDaysAgo: 10,
        unitIndex: 0,
        resolvedDaysAgo: 9,
        workOrder: {
          title: 'Replace the tablet charging dock',
          status: 'completed',
          lead: 'lead2',
          startedDaysAgo: 10,
          completedDaysAgo: 9,
          checklist: [{ label: 'Swap the dock and charge to 100%', done: true }],
        },
        comments: [{ author: 'emp2', body: 'Tablet held charge all day today.', afterHours: 30 }],
      },
      {
        title: 'Shredder jammed and overheating',
        description: 'Paper is jammed in the cutter and the motor smells hot. Unplugged.',
        category: 'it-network',
        priority: 'low',
        status: 'cancelled',
        requester: 'emp1',
        createdDaysAgo: 12,
        unitIndex: 1,
        reason: 'replaced_by_new_unit',
        comments: [
          {
            author: 'pm',
            body: 'We replaced it with a new shredder instead of repairing this one.',
            afterHours: 20,
          },
        ],
      },
      {
        title: 'Emergency exit sign not lit',
        description: 'The exit sign above the stairwell door is dark. The corridor light works.',
        category: 'safety',
        priority: 'high',
        status: 'pending',
        requester: 'emp3',
        createdDaysAgo: 0,
        unitIndex: 2,
      },
    ],
  },
];

const HORIZON_PROPERTIES: DemoPropertySpec[] = [
  {
    name: 'Horizon HQ Studio',
    code: 'HZN-STUDIO',
    address: '3 Abdel Khalek Tharwat, Downtown',
    city: 'Cairo',
    building: { name: 'Studio Block', floors: 2 },
    units: [
      { label: 'Studio A', floor: 1 },
      { label: 'Studio B', floor: 1 },
      { label: 'Camera Bay', floor: 2 },
    ],
    requests: [
      {
        title: 'Studio A strobe head not firing',
        description:
          'One of the four strobes does not fire from the console, though the modelling lamp works.',
        category: 'electrical',
        priority: 'high',
        status: 'in_progress',
        requester: 'emp1',
        createdDaysAgo: 2,
        unitIndex: 0,
        workOrder: {
          title: 'Repair the Studio A strobe head',
          status: 'in_progress',
          lead: 'lead1',
          startedDaysAgo: 2,
          checklist: [
            { label: 'Swap the head onto a known-good cable', done: true },
            { label: 'Replace the flash tube', done: false },
            { label: 'Test on a full shoot sequence', done: false },
          ],
          log: {
            author: 'lead1',
            minutes: 30,
            note: 'Cable and console channel are fine; the tube is the fault.',
          },
        },
        comments: [
          {
            author: 'lead1',
            body: 'Confirmed it is the head, not the console. Flash tube ordered.',
            afterHours: 2,
          },
          {
            author: 'emp1',
            body: 'Can we get it before Thursday? We have a two-day shoot booked.',
            afterHours: 3,
          },
        ],
        attachments: [{ fileName: 'studio-a-strobe.png', label: 'hzn-strobe' }],
      },
      {
        title: 'Blackout curtain track jammed',
        description:
          'The track sticks halfway and the curtain will not close fully, so the set cannot be blacked out.',
        category: 'joinery',
        priority: 'medium',
        status: 'assigned',
        requester: 'emp2',
        createdDaysAgo: 1,
        unitIndex: 0,
        workOrder: {
          title: 'Free the blackout track and replace the runners',
          status: 'assigned',
          lead: 'lead1',
          scheduledInDays: 1,
          checklist: [
            { label: 'Remove the bent runners', done: false },
            { label: 'Straighten the track', done: false },
            { label: 'Test the full travel', done: false },
          ],
        },
      },
      {
        title: 'Cyclorama paint scuffed after the shoot',
        description: 'Boot marks and a scuff across the lower cyc that will show in wide shots.',
        category: 'cleaning',
        priority: 'low',
        status: 'resolved',
        requester: 'emp3',
        createdDaysAgo: 7,
        unitIndex: 0,
        resolvedDaysAgo: 6,
        workOrder: {
          title: 'Repaint the lower cyclorama',
          status: 'completed',
          lead: 'lead2',
          startedDaysAgo: 7,
          completedDaysAgo: 6,
          checklist: [
            { label: 'Sand and clean the scuff', done: true },
            { label: 'Repaint and dry', done: true },
          ],
        },
      },
      {
        title: 'Floor socket dead under the light stand',
        description:
          'The socket at the back of Studio B has no power; the stand has been moved to another.',
        category: 'electrical',
        priority: 'medium',
        status: 'pending',
        requester: 'emp1',
        createdDaysAgo: 3,
        unitIndex: 1,
      },
      {
        title: 'Studio B heating stuck on',
        description: 'The heater runs continuously and the studio reached 30°C during a shoot.',
        category: 'hvac',
        priority: 'high',
        status: 'waiting_parts',
        requester: 'emp4',
        createdDaysAgo: 4,
        unitIndex: 1,
        workOrder: {
          title: 'Replace the Studio B thermostat',
          status: 'waiting_parts',
          lead: 'lead1',
          startedDaysAgo: 4,
          checklist: [
            { label: 'Isolate the heater', done: true },
            { label: 'Fit the replacement thermostat', done: false },
          ],
        },
      },
      {
        title: 'Soundproof door seal worn through',
        description:
          'A visible gap along the bottom seal; audio from the corridor is audible on set.',
        category: 'joinery',
        priority: 'medium',
        status: 'assigned',
        requester: 'emp2',
        createdDaysAgo: 5,
        unitIndex: 1,
        workOrder: {
          title: 'Replace the Studio B door seal',
          status: 'assigned',
          lead: 'lead2',
          scheduledInDays: 2,
          checklist: [{ label: 'Fit the new seal and test', done: false }],
        },
      },
      {
        title: 'Camera bay shelving pulling away from the wall',
        description:
          'The top shelf has dropped 10mm at one end. Loaded with lenses, so taken down.',
        category: 'safety',
        priority: 'critical',
        status: 'in_progress',
        requester: 'lead1',
        createdDaysAgo: 1,
        unitIndex: 2,
        workOrder: {
          title: 'Re-fix and reload the camera bay shelving',
          status: 'in_progress',
          lead: 'lead2',
          startedDaysAgo: 1,
          checklist: [
            { label: 'Empty the shelf', done: true },
            { label: 'Replace the anchors', done: false },
            { label: 'Reload and check level', done: false },
          ],
        },
        attachments: [{ fileName: 'shelving-anchor.png', label: 'hzn-shelf' }],
      },
      {
        title: 'Track light flickering over the set',
        description: 'One track head flickers when the dimmer is below 40%.',
        category: 'electrical',
        priority: 'low',
        status: 'closed',
        requester: 'emp3',
        createdDaysAgo: 14,
        unitIndex: 0,
        resolvedDaysAgo: 13,
        closedDaysAgo: 11,
        workOrder: {
          title: 'Replace the flickering track head',
          status: 'completed',
          lead: 'lead1',
          startedDaysAgo: 14,
          completedDaysAgo: 13,
          checklist: [{ label: 'Swap the head and dim-test', done: true }],
        },
      },
      {
        title: 'Lifted floor panel is a trip hazard',
        description: 'A panel near the cyc has lifted at one corner and catches shoes.',
        category: 'safety',
        priority: 'high',
        status: 'resolved',
        requester: 'emp1',
        createdDaysAgo: 8,
        unitIndex: 0,
        resolvedDaysAgo: 7,
        workOrder: {
          title: 'Re-seat the lifted studio floor panel',
          status: 'completed',
          lead: 'lead2',
          startedDaysAgo: 8,
          completedDaysAgo: 7,
          checklist: [{ label: 'Re-seat and check the surrounding panels', done: true }],
        },
      },
      {
        title: 'Smoke machine residue on the walls',
        description: 'A sticky film from last month’s shoot is visible under the lights.',
        category: 'cleaning',
        priority: 'low',
        status: 'pending',
        requester: 'emp4',
        createdDaysAgo: 6,
        unitIndex: 0,
      },
    ],
  },
  {
    name: 'Downtown Client Studio',
    code: 'HZN-CLIENT',
    address: '17 Sherif Street, Downtown',
    city: 'Cairo',
    building: { name: 'Client Suite', floors: 3 },
    units: [
      { label: 'Meeting Suite', floor: 1 },
      { label: 'Presentation Room', floor: 2 },
      { label: 'Client Lounge', floor: 3 },
    ],
    requests: [
      {
        title: 'Presentation TV has a dead column of pixels',
        description:
          'A vertical green line down the left third. Clients notice it in every review.',
        category: 'it-network',
        priority: 'high',
        status: 'waiting_parts',
        requester: 'pm',
        createdDaysAgo: 6,
        unitIndex: 1,
        workOrder: {
          title: 'Replace the presentation room panel',
          status: 'waiting_parts',
          lead: 'lead2',
          startedDaysAgo: 6,
          checklist: [
            { label: 'Confirm the panel is the fault, not the source', done: true },
            { label: 'Mount the replacement panel', done: false },
          ],
        },
        comments: [
          {
            author: 'pm',
            internal: true,
            body: 'Clients have mentioned it twice. Prioritise before the pitch on the 20th.',
            afterHours: 2,
          },
        ],
      },
      {
        title: 'Espresso machine leaking at the group head',
        description: 'Water pools on the counter and the pressure gauge drops during extraction.',
        category: 'plumbing',
        priority: 'medium',
        status: 'assigned',
        requester: 'emp2',
        createdDaysAgo: 2,
        unitIndex: 2,
        workOrder: {
          title: 'Reseal the espresso group head',
          status: 'assigned',
          lead: 'lead1',
          scheduledInDays: 1,
          checklist: [
            { label: 'Replace the group gasket', done: false },
            { label: 'Test extraction pressure', done: false },
          ],
        },
      },
      {
        title: 'Client suite door keycard intermittent',
        description: 'The door opens on the second or third tap. Visitors end up waiting outside.',
        category: 'it-network',
        priority: 'medium',
        status: 'resolved',
        requester: 'emp3',
        createdDaysAgo: 9,
        unitIndex: 0,
        resolvedDaysAgo: 8,
        workOrder: {
          title: 'Replace the client suite card reader',
          status: 'completed',
          lead: 'lead2',
          startedDaysAgo: 9,
          completedDaysAgo: 8,
          checklist: [{ label: 'Swap the reader and test five cards', done: true }],
        },
      },
      {
        title: 'Ceiling speaker rattling during calls',
        description:
          'The speaker in the meeting suite buzzes on low frequencies and is picked up by the room mic.',
        category: 'it-network',
        priority: 'low',
        status: 'pending',
        requester: 'emp1',
        createdDaysAgo: 4,
        unitIndex: 0,
      },
      {
        title: 'Sofa armrest detaching in the client lounge',
        description: 'The right armrest rocks and the fixing screws are exposed.',
        category: 'joinery',
        priority: 'low',
        status: 'in_progress',
        requester: 'emp4',
        createdDaysAgo: 3,
        unitIndex: 2,
        workOrder: {
          title: 'Re-fix the lounge sofa armrest',
          status: 'in_progress',
          lead: 'lead1',
          startedDaysAgo: 3,
          checklist: [
            { label: 'Tighten and reinforce the fixing', done: true },
            { label: 'Check the other arm', done: false },
          ],
        },
      },
      {
        title: 'Stale air in the small presentation room',
        description: 'No airflow with the door closed; people get sleepy in a 30-minute review.',
        category: 'hvac',
        priority: 'medium',
        status: 'assigned',
        requester: 'pm',
        createdDaysAgo: 5,
        unitIndex: 1,
        workOrder: {
          title: 'Restore ventilation in the small presentation room',
          status: 'assigned',
          lead: 'lead1',
          scheduledInDays: 2,
          checklist: [
            { label: 'Check the extract fan', done: false },
            { label: 'Clear the duct grille', done: false },
          ],
        },
      },
      {
        title: 'Window condensation damaging the sill',
        description: 'Paint is bubbling on the meeting suite sill from repeated condensation.',
        category: 'joinery',
        priority: 'medium',
        status: 'pending',
        requester: 'emp3',
        createdDaysAgo: 7,
        unitIndex: 0,
        attachments: [{ fileName: 'sill-condensation.png', label: 'hzn-sill' }],
      },
      {
        title: 'Lighting scene controller unresponsive',
        description: 'The wall panel does not change scenes; the room is stuck on “presentation”.',
        category: 'electrical',
        priority: 'medium',
        status: 'resolved',
        requester: 'emp2',
        createdDaysAgo: 11,
        unitIndex: 1,
        resolvedDaysAgo: 10,
        workOrder: {
          title: 'Replace the lighting scene panel',
          status: 'completed',
          lead: 'lead2',
          startedDaysAgo: 11,
          completedDaysAgo: 10,
          checklist: [{ label: 'Swap the panel and re-programme scenes', done: true }],
        },
      },
      {
        title: 'Network port in the boardroom is dead',
        description: 'No link light on the wall port; the room relies on WiFi for client laptops.',
        category: 'it-network',
        priority: 'high',
        status: 'in_progress',
        requester: 'emp1',
        createdDaysAgo: 2,
        unitIndex: 1,
        workOrder: {
          title: 'Restore the boardroom network drop',
          status: 'in_progress',
          lead: 'lead2',
          startedDaysAgo: 2,
          checklist: [
            { label: 'Test the patch panel port', done: true },
            { label: 'Re-terminate the wall outlet', done: false },
          ],
        },
      },
      {
        title: 'Loose skirting in the corridor',
        description: 'A metre of skirting has come away from the wall outside the lounge.',
        category: 'joinery',
        priority: 'low',
        status: 'rejected',
        requester: 'emp4',
        createdDaysAgo: 13,
        unitIndex: 2,
        reason: 'scheduled_alongside_corridor_refresh',
      },
    ],
  },
  {
    name: 'Print Production Unit',
    code: 'HZN-PRINT',
    address: '40 Industrial Estate, Shubra',
    city: 'Cairo',
    building: { name: 'Print Hall', floors: 1 },
    units: [
      { label: 'Press Bay', floor: 0 },
      { label: 'Finishing Room', floor: 0 },
      { label: 'Paper Store', floor: 0 },
    ],
    requests: [
      {
        title: 'Press 2 leaving streaks on coated stock',
        description:
          'A repeating streak every 30cm on coated paper. Suspected a roller or drum issue.',
        category: 'hvac',
        priority: 'critical',
        status: 'in_progress',
        requester: 'lead2',
        createdDaysAgo: 1,
        unitIndex: 0,
        workOrder: {
          title: 'Diagnose and clear the Press 2 streaking',
          status: 'in_progress',
          lead: 'lead2',
          startedDaysAgo: 1,
          checklist: [
            { label: 'Print a test sheet and measure the repeat', done: true },
            { label: 'Inspect the transfer roller', done: true },
            { label: 'Replace the drum blade', done: false },
          ],
          log: {
            author: 'lead2',
            minutes: 95,
            note: 'Repeat distance matches the drum circumference; blade is worn.',
          },
        },
        comments: [
          {
            author: 'lead2',
            body: 'Test sheet shows the repeat at 94mm, which matches the drum. Blade swap will confirm.',
            afterHours: 2,
          },
          {
            author: 'pm',
            internal: true,
            body: 'Press 2 is on the client promise for Friday. If the blade does not land tomorrow, tell me and I will move the job to Press 1.',
            afterHours: 3,
          },
          { author: 'emp2', body: 'Holding the Friday run until we hear back.', afterHours: 4 },
        ],
        attachments: [{ fileName: 'press2-streak-test.png', label: 'hzn-press2' }],
      },
      {
        title: 'Guillotine guard sticking',
        description: 'The safety guard does not return freely; operators have to lift it by hand.',
        category: 'safety',
        priority: 'critical',
        status: 'assigned',
        requester: 'emp2',
        createdDaysAgo: 1,
        unitIndex: 1,
        workOrder: {
          title: 'Service the guillotine guard mechanism',
          status: 'assigned',
          lead: 'lead1',
          scheduledInDays: 0,
          checklist: [
            { label: 'Take the machine out of service', done: false },
            { label: 'Replace the guard springs', done: false },
            { label: 'Test the two-hand control', done: false },
          ],
        },
        comments: [
          {
            author: 'lead1',
            body: 'Machine tagged out. Nobody should use the guillotine until the guard is fixed.',
            afterHours: 1,
          },
        ],
        attachments: [{ fileName: 'guillotine-tagout.png', label: 'hzn-guillotine' }],
      },
      {
        title: 'Ink fume extraction noisy and weak',
        description:
          'The extractor is much louder than last month and the smell lingers in the press bay.',
        category: 'hvac',
        priority: 'high',
        status: 'waiting_parts',
        requester: 'emp3',
        createdDaysAgo: 4,
        unitIndex: 0,
        workOrder: {
          title: 'Replace the press bay extraction fan',
          status: 'waiting_parts',
          lead: 'lead2',
          startedDaysAgo: 4,
          checklist: [
            { label: 'Confirm the fan bearing is failing', done: true },
            { label: 'Fit the replacement fan', done: false },
          ],
        },
      },
      {
        title: 'Paper stacker jamming on A3 jobs',
        description: 'A3 sheets jam in the stacker every few hundred copies; A4 runs fine.',
        category: 'joinery',
        priority: 'medium',
        status: 'resolved',
        requester: 'emp1',
        createdDaysAgo: 8,
        unitIndex: 0,
        resolvedDaysAgo: 7,
        workOrder: {
          title: 'Adjust the stacker guides for A3',
          status: 'completed',
          lead: 'lead1',
          startedDaysAgo: 8,
          completedDaysAgo: 7,
          checklist: [
            { label: 'Reset the guide width', done: true },
            { label: 'Run 500 A3 sheets', done: true },
          ],
        },
      },
      {
        title: 'Damp paper in the store after a roof leak',
        description:
          'Two pallets near the north wall are wicking moisture and cannot be used for colour work.',
        category: 'plumbing',
        priority: 'high',
        status: 'assigned',
        requester: 'lead2',
        createdDaysAgo: 3,
        unitIndex: 2,
        workOrder: {
          title: 'Seal the roof leak above the paper store',
          status: 'assigned',
          lead: 'lead2',
          scheduledInDays: 2,
          checklist: [
            { label: 'Locate the leak path', done: false },
            { label: 'Seal and dry the area', done: false },
          ],
        },
      },
      {
        title: 'Compressor pressure dropping midday',
        description:
          'Pressure falls from 8 to 5 bar in the afternoon, which affects the press air supply.',
        category: 'electrical',
        priority: 'high',
        status: 'in_progress',
        requester: 'lead1',
        createdDaysAgo: 5,
        unitIndex: 0,
        workOrder: {
          title: 'Investigate the afternoon compressor pressure drop',
          status: 'in_progress',
          lead: 'lead1',
          startedDaysAgo: 5,
          checklist: [
            { label: 'Log pressure through the day', done: true },
            { label: 'Check for a leaking dryer', done: false },
          ],
        },
      },
      {
        title: 'Binding punch needle misaligned',
        description: 'Holes are 2mm off centre on the left edge, which shows on finished booklets.',
        category: 'joinery',
        priority: 'medium',
        status: 'pending',
        requester: 'emp4',
        createdDaysAgo: 2,
        unitIndex: 1,
      },
      {
        title: 'Loading bay door slow to close',
        description: 'The shutter takes over a minute to close and stops halfway on cold mornings.',
        category: 'joinery',
        priority: 'medium',
        status: 'pending',
        requester: 'emp3',
        createdDaysAgo: 6,
        unitIndex: 2,
      },
      {
        title: 'Laminator rollers squeaking',
        description:
          'A high squeak from the roller bearings that gets worse as the machine warms up.',
        category: 'electrical',
        priority: 'low',
        status: 'closed',
        requester: 'emp1',
        createdDaysAgo: 20,
        resolvedDaysAgo: 19,
        closedDaysAgo: 17,
        workOrder: {
          title: 'Lubricate and inspect the laminator rollers',
          status: 'completed',
          lead: 'lead1',
          startedDaysAgo: 20,
          completedDaysAgo: 19,
          checklist: [{ label: 'Lubricate the bearings and run a test', done: true }],
        },
      },
      {
        title: 'Fire extinguisher past its inspection date',
        description: 'The CO₂ extinguisher by the press has a service label from two years ago.',
        category: 'safety',
        priority: 'high',
        status: 'pending',
        requester: 'admin',
        createdDaysAgo: 0,
        unitIndex: 0,
      },
    ],
  },
  {
    name: 'Remote Editing Suite',
    code: 'HZN-EDIT',
    address: '9 Yehia Ibrahim, Zamalek',
    city: 'Cairo',
    building: { name: 'Edit Block', floors: 2 },
    units: [
      { label: 'Edit 1', floor: 1 },
      { label: 'Edit 2', floor: 1 },
      { label: 'Server Nook', floor: 2 },
    ],
    requests: [
      {
        title: 'Edit 1 monitor colour drifting',
        description:
          'Grading looks correct on the reference monitor but green on delivery; the suite display is suspected.',
        category: 'it-network',
        priority: 'high',
        status: 'in_progress',
        requester: 'emp1',
        createdDaysAgo: 2,
        unitIndex: 0,
        workOrder: {
          title: 'Profile and if needed replace the Edit 1 display',
          status: 'in_progress',
          lead: 'lead2',
          startedDaysAgo: 2,
          checklist: [
            { label: 'Profile with the colorimeter', done: true },
            { label: 'Compare against the reference monitor', done: false },
          ],
        },
        comments: [
          {
            author: 'lead2',
            body: 'Profiled the display and it drifts 6 delta-E in the shadows after 30 minutes warm.',
            afterHours: 3,
          },
          {
            author: 'emp1',
            body: 'That would explain the green cast on delivery. Using the reference monitor for sign-off meanwhile.',
            afterHours: 5,
          },
        ],
      },
      {
        title: 'Rack cabinet fan noisy',
        description: 'A constant whine from the server nook is audible through the wall of Edit 2.',
        category: 'hvac',
        priority: 'medium',
        status: 'assigned',
        requester: 'emp2',
        createdDaysAgo: 3,
        unitIndex: 2,
        workOrder: {
          title: 'Replace the noisy rack cabinet fan',
          status: 'assigned',
          lead: 'lead1',
          scheduledInDays: 1,
          checklist: [{ label: 'Swap the fan and check temperatures', done: false }],
        },
      },
      {
        title: 'KVM switch dropping the keyboard',
        description: 'The keyboard stops responding for a few seconds when switching machines.',
        category: 'it-network',
        priority: 'medium',
        status: 'resolved',
        requester: 'emp3',
        createdDaysAgo: 10,
        unitIndex: 1,
        resolvedDaysAgo: 9,
        workOrder: {
          title: 'Replace the Edit 2 KVM switch',
          status: 'completed',
          lead: 'lead2',
          startedDaysAgo: 10,
          completedDaysAgo: 9,
          checklist: [{ label: 'Swap the KVM and test all inputs', done: true }],
        },
      },
      {
        title: 'Chair gas lift failing in Edit 1',
        description:
          'The chair sinks slowly while working. Swapped with a spare but the spare is also soft.',
        category: 'joinery',
        priority: 'low',
        status: 'pending',
        requester: 'emp4',
        createdDaysAgo: 4,
        unitIndex: 0,
      },
      {
        title: 'Acoustic panel falling from the wall',
        description: 'The panel above the desk has come away at two corners and is hanging.',
        category: 'safety',
        priority: 'high',
        status: 'resolved',
        requester: 'emp1',
        createdDaysAgo: 7,
        unitIndex: 0,
        resolvedDaysAgo: 6,
        workOrder: {
          title: 'Re-fix the Edit 1 acoustic panel',
          status: 'completed',
          lead: 'lead1',
          startedDaysAgo: 7,
          completedDaysAgo: 6,
          checklist: [{ label: 'Re-fix with proper anchors', done: true }],
        },
        attachments: [{ fileName: 'acoustic-panel-fix.png', label: 'hzn-panel' }],
      },
      {
        title: 'Door handle loose on Edit 2',
        description: 'The lever turns past its stop and the door needs a shoulder to open.',
        category: 'joinery',
        priority: 'medium',
        status: 'assigned',
        requester: 'emp2',
        createdDaysAgo: 1,
        unitIndex: 1,
        workOrder: {
          title: 'Replace the Edit 2 door handle',
          status: 'assigned',
          lead: 'lead1',
          scheduledInDays: 1,
          checklist: [{ label: 'Fit the new handle and align the latch', done: false }],
        },
      },
      {
        title: 'Warm air blowing from the ceiling vent in Edit 2',
        description: 'The vent pushes warm air in the afternoon even with the AC set low.',
        category: 'hvac',
        priority: 'medium',
        status: 'waiting_parts',
        requester: 'emp3',
        createdDaysAgo: 5,
        unitIndex: 1,
        workOrder: {
          title: 'Service the Edit 2 ceiling cassette',
          status: 'waiting_parts',
          lead: 'lead2',
          startedDaysAgo: 5,
          checklist: [
            { label: 'Check the actuator', done: true },
            { label: 'Fit the replacement actuator', done: false },
          ],
        },
      },
      {
        title: 'Cable management tray detached',
        description: 'The tray under the desk has come away on one side and the cables hang loose.',
        category: 'joinery',
        priority: 'low',
        status: 'pending',
        requester: 'emp4',
        createdDaysAgo: 8,
        unitIndex: 0,
      },
      {
        title: 'Overhead light buzzing in Edit 2',
        description: 'An audible buzz from the driver that is picked up on quiet recordings.',
        category: 'electrical',
        priority: 'medium',
        status: 'closed',
        requester: 'emp1',
        createdDaysAgo: 16,
        resolvedDaysAgo: 15,
        closedDaysAgo: 14,
        workOrder: {
          title: 'Replace the buzzing LED driver',
          status: 'completed',
          lead: 'lead1',
          startedDaysAgo: 16,
          completedDaysAgo: 15,
          checklist: [{ label: 'Swap the driver and listen', done: true }],
        },
      },
      {
        title: 'Network drop to the NAS intermittent',
        description:
          'Media transfers stall every few minutes; other traffic on the same switch is fine.',
        category: 'it-network',
        priority: 'critical',
        status: 'pending',
        requester: 'lead2',
        createdDaysAgo: 0,
        unitIndex: 2,
        comments: [
          {
            author: 'lead2',
            body: 'Packet loss to the NAS spikes to 4% every few minutes; the switch port shows no errors.',
            afterHours: 1,
          },
          {
            author: 'pm',
            body: 'This blocks the two deliveries due this week — treat it as the top item today.',
            afterHours: 2,
          },
        ],
        attachments: [{ fileName: 'nas-packet-loss.png', label: 'hzn-nas' }],
      },
    ],
  },
];

const ACME_CATEGORIES = CATEGORIES_FACILITIES;
const HORIZON_CATEGORIES = CATEGORIES_FACILITIES;

export const DEMO_ORGANIZATIONS: Record<DemoOrg, DemoOrgDefinition> = {
  acme: {
    org: 'acme',
    name: 'Acme Technology Solutions',
    timezone: 'Africa/Cairo',
    members: ACME_MEMBERS,
    categories: ACME_CATEGORIES,
    properties: ACME_PROPERTIES.map((p) => withCategories(p, ACME_CATEGORIES)),
  },
  horizon: {
    org: 'horizon',
    name: 'Horizon Creative Agency',
    timezone: 'Africa/Cairo',
    members: HORIZON_MEMBERS,
    categories: HORIZON_CATEGORIES,
    properties: HORIZON_PROPERTIES.map((p) => withCategories(p, HORIZON_CATEGORIES)),
  },
};

/** Both tenants, in a fixed order, so the seed's output is stable. */
export const DEMO_ORG_ORDER: DemoOrg[] = ['acme', 'horizon'];

/**
 * A request whose status is `resolved` or `closed` needs a resolution time, and one
 * whose work order completed needs a completion time. Keeping the arithmetic here
 * means the dataset can be written in days without repeating `Date` maths at every
 * call site.
 */
export function daysBefore(anchor: Date, days: number): Date {
  return new Date(anchor.getTime() - days * 24 * 60 * 60_000);
}

export function hoursAfter(date: Date, hours: number): Date {
  return new Date(date.getTime() + hours * 60 * 60_000);
}
