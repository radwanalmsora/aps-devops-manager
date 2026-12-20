'use strict';

/** Central constants. Nothing in here touches the VS Code API, so it is unit-testable. */

const APS_HOST = 'https://developer.api.autodesk.com';
const TOKEN_ENDPOINT = `${APS_HOST}/authentication/v2/token`;
const AUTHORIZE_ENDPOINT = `${APS_HOST}/authentication/v2/authorize`;

/** Regions that APS OSS / Model Derivative / Design Automation / Webhooks really expose. */
const REGIONS = {
  US: {
    id: 'US',
    label: 'United States',
    description: 'Default APS region (OSS "US", Model Derivative US, Design Automation us-east)',
    mdPrefix: '',
    mdDestination: 'us',
    daPath: 'us-east',
    viewerApiSuffix: '',
  },
  EMEA: {
    id: 'EMEA',
    label: 'Europe, Middle East & Africa',
    description: 'EMEA data residency (OSS "EMEA", Model Derivative EU, Design Automation europe-west)',
    mdPrefix: '/regions/eu',
    mdDestination: 'emea',
    daPath: 'europe-west',
    viewerApiSuffix: '_EU',
  },
};

const DEFAULT_REGION = 'US';

/** Scopes requested for 2-legged (client credentials) tokens when the user did not customise them. */
const DEFAULT_SCOPES = [
  'data:read',
  'data:write',
  'data:create',
  'bucket:create',
  'bucket:read',
  'bucket:update',
  'bucket:delete',
  'code:all',
  'viewables:read',
];

/** Scopes requested for 3-legged (user) tokens. */
const DEFAULT_THREE_LEGGED_SCOPES = ['data:read', 'data:write', 'data:create', 'account:read', 'viewables:read'];

const KNOWN_SCOPES = [
  { id: 'data:read', detail: 'Read files, folders, buckets metadata, Model Derivative manifests' },
  { id: 'data:write', detail: 'Modify data, start translation jobs, upload to OSS' },
  { id: 'data:create', detail: 'Create new data and upload new objects' },
  { id: 'data:search', detail: 'Search data' },
  { id: 'bucket:create', detail: 'Create OSS buckets' },
  { id: 'bucket:read', detail: 'List and read OSS buckets' },
  { id: 'bucket:update', detail: 'Update OSS buckets' },
  { id: 'bucket:delete', detail: 'Delete OSS buckets' },
  { id: 'code:all', detail: 'Design Automation: bundles, activities, work items' },
  { id: 'account:read', detail: 'Read hubs and account information' },
  { id: 'account:write', detail: 'Manage account information' },
  { id: 'user-profile:read', detail: 'Read the signed-in user profile' },
  { id: 'viewables:read', detail: 'Read-only access for the Viewer (safe to hand to a browser)' },
];

const TRANSLATION_FORMATS = [
  { id: 'svf2', label: 'SVF2', detail: 'Optimised streaming format for the Viewer (recommended)', views: true },
  { id: 'svf', label: 'SVF', detail: 'Classic Viewer format', views: true },
  { id: 'obj', label: 'OBJ', detail: 'Wavefront mesh', views: false },
  { id: 'stl', label: 'STL', detail: '3D-printing mesh', views: false },
  { id: 'step', label: 'STEP', detail: 'CAD exchange (solid models)', views: false },
  { id: 'iges', label: 'IGES', detail: 'CAD exchange (legacy)', views: false },
  { id: 'ifc', label: 'IFC', detail: 'BIM exchange (Revit input)', views: false },
];

const BUCKET_POLICIES = [
  { id: 'transient', label: 'transient', detail: 'Objects are deleted after 24 hours' },
  { id: 'temporary', label: 'temporary', detail: 'Objects are deleted after 30 days' },
  { id: 'persistent', label: 'persistent', detail: 'Objects are kept until you delete them' },
];

const WEBHOOK_SYSTEMS = {
  data: {
    label: 'Data Management',
    scopeKey: 'folder',
    scopeHint: 'Folder URN, e.g. urn:adsk.wipprod:fs.folder:co.XXXXXXXX',
    events: [
      'dm.version.added',
      'dm.version.modified',
      'dm.version.deleted',
      'dm.version.moved',
      'dm.version.moved.out',
      'dm.version.copied',
      'dm.folder.added',
      'dm.folder.modified',
      'dm.folder.deleted',
      'dm.folder.moved',
      'dm.folder.moved.out',
      'dm.folder.copied',
    ],
  },
  derivative: {
    label: 'Model Derivative',
    scopeKey: 'workflow',
    scopeHint: 'Workflow id you also pass as misc.workflow in translation jobs',
    events: ['extraction.finished', 'extraction.updated'],
  },
};

module.exports = {
  APS_HOST,
  TOKEN_ENDPOINT,
  AUTHORIZE_ENDPOINT,
  REGIONS,
  DEFAULT_REGION,
  DEFAULT_SCOPES,
  DEFAULT_THREE_LEGGED_SCOPES,
  KNOWN_SCOPES,
  TRANSLATION_FORMATS,
  BUCKET_POLICIES,
  WEBHOOK_SYSTEMS,
};
