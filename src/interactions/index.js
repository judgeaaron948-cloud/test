'use strict';

/**
 * Component router. Custom IDs are `namespace:action:args`, and the namespace
 * selects the handler. Everything here is keyed by fixed IDs, so the buttons
 * and menus on posted messages keep working after a restart.
 *
 * Namespaces owned by a command's own collector (the builders, confirmations,
 * and /server's forms) are deliberately absent.
 */

const paginator = require('../lib/paginator');
const grade = require('./grade');
const tail = require('./tail');
const hub = require('./hub');
const roles = require('./roles');
const verify = require('./verify');
const ticket = require('./ticket');
const help = require('./help');
const views = require('../lib/views');
const devCommands = require('../lib/devCommands');

// Every interactive view registers itself when its module loads.
require('../views');

const handlers = new Map([
  [help.namespace, help.execute],
  [views.NAMESPACE, views.handle],
  [grade.namespace, grade.execute],
  [tail.namespace, tail.execute],
  [hub.namespace, hub.execute],
  [roles.namespace, roles.execute],
  [verify.namespace, verify.execute],
  [ticket.namespace, ticket.execute],
  ['page', (interaction, action, token) => paginator.handle(interaction, action, token)],
  // "Don't message me again" on a DM from the team ($dmuser).
  ['devdm', (interaction, action) => (action === 'optout' ? devCommands.optOut(interaction) : interaction.deferUpdate())],
]);

/** Namespaces owned by a command's own collector; the router ignores them. */
const COLLECTOR_NAMESPACES = new Set(['betslip', 'confirm', 'settle', 'editbet', 'parlay', 'server']);

module.exports = { handlers, COLLECTOR_NAMESPACES, grade, tail };
