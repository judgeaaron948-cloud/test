'use strict';

/**
 * Clickable slash command mentions, `</name sub:id>`. Discord needs the
 * command's ID, which the ready event fetches; until then a mention falls
 * back to the name as code.
 */

const SUBCOMMAND = 1;

function commandId(client, root) {
  const cache = client.application?.commands?.cache;
  if (!cache) return null;
  return [...cache.values()].find((command) => command.name === root)?.id ?? null;
}

/** `</config view:123>` when the ID is known, else `` `/config view` ``. */
function mention(client, path) {
  const [root, sub] = path.split(' ');
  const json = client.commands?.get(root)?.data.toJSON();
  const hasSubcommands = json?.options?.some((option) => option.type === SUBCOMMAND);
  const id = commandId(client, root);
  // A command with subcommands is only clickable through one of them.
  if (!id || (hasSubcommands && !sub)) return `\`/${path}\``;
  return `</${path}:${id}>`;
}

/** Fetch command IDs once if the ready event could not, so mentions are clickable. */
async function ensureCommandIds(client) {
  const commands = client.application?.commands;
  if (!commands || commands.cache.size) return;
  await Promise.race([commands.fetch(), new Promise((resolve) => { setTimeout(resolve, 1500); })]).catch(() => {});
}

module.exports = { mention, ensureCommandIds, commandId };
