'use strict';

/**
 * Ungraded-pick reminders.
 *
 * Everything the tracker reports is downstream of picks actually being graded.
 * A forgotten slip does not just sit there: it quietly holds units out of the
 * ROI denominator and leaves the capper's record understated. This sweeps for
 * picks that have been pending too long and nudges the capper once each.
 */

const { Betslip, Settings } = require('../models');
const { STATUS, EMOJI, LIMITS, sportEmoji } = require('../config/constants');
const embeds = require('../lib/embeds');
const fmt = require('../lib/format');
const logger = require('../lib/logger').child('reminders');

const SWEEP_INTERVAL_MS = 30 * 60 * 1000; // every half hour
const MAX_LISTED = 5;

/** Jump link to a slip, when the message is still addressable. */
function jumpLink(bet) {
  if (!bet.channelId || !bet.messageId || bet.messageId.startsWith('pending-')) return null;
  return `https://discord.com/channels/${bet.guildId}/${bet.channelId}/${bet.messageId}`;
}

/** The reminder embed for one capper's overdue slips. */
function reminderEmbed(bets, { guildName, hours }) {
  const lines = bets.slice(0, MAX_LISTED).map((bet) => {
    const link = jumpLink(bet);
    const title = link ? `[${fmt.truncate(bet.title, 40)}](${link})` : fmt.truncate(bet.title, 40);
    return `${sportEmoji(bet.sport)} **${title}**\n`
      + `⠀⠀\`${bet.units}U @ ${bet.americanOdds}\` ${EMOJI.dot} posted ${fmt.relative(bet.createdAt)}`;
  });

  const overflow = bets.length - MAX_LISTED;
  const body = lines.join('\n')
    + (overflow > 0 ? `\n\n…and ${overflow} more. Run \`/pending\` to see them all.` : '');

  return embeds
    .warning(
      `You have **${bets.length}** ${fmt.plural(bets.length, 'pick')} in **${guildName}** `
      + `still waiting to be graded after ${hours} ${fmt.plural(hours, 'hour')}.\n\n`
      + 'Until they are settled they are left out of your profit, ROI, and record.',
    )
    .setTitle(`${EMOJI.clock} Picks Awaiting a Result`)
    .addFields({
      name: `${EMOJI.ticket} Pending`,
      // Guard the hard limit: long pick titles can still overrun five lines.
      value: fmt.truncate(body, LIMITS.embedFieldValue),
    })
    .setFooter({ text: 'BetBuddies • grade with the buttons under each pick, or /settle' });
}

/** Deliver one capper's reminder by DM or in the results channel. */
async function notify(client, { guild, settings, capperId, bets }) {
  const embed = reminderEmbed(bets, { guildName: guild.name, hours: settings.reminderHours });
  const mode = settings.reminderMode ?? 'dm';

  if (mode === 'dm') {
    try {
      const user = await client.users.fetch(capperId);
      await user.send({ embeds: [embed] });
      return true;
    } catch (error) {
      // Closed DMs are the normal case, not an error worth shouting about.
      logger.debug(`DM to ${capperId} failed (${error.message}); falling back to channel`);
    }
  }

  const channelId = settings.resultsChannelId || settings.playsChannelId || settings.logsChannelId;
  if (!channelId) return false;

  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isTextBased()) return false;

    await channel.send({
      content: `<@${capperId}>`,
      embeds: [embed],
      allowedMentions: { users: [capperId] },
    });
    return true;
  } catch (error) {
    logger.warn(`Could not deliver reminder in guild ${guild.id}: ${error.message}`);
    return false;
  }
}

/**
 * One sweep across every guild the bot is in.
 * Exported so it can be triggered manually and unit-tested.
 */
async function sweep(client) {
  const configs = await Settings.findWithReminders();
  if (!configs.length) return { guilds: 0, reminded: 0 };

  let reminded = 0;

  for (const settings of configs) {
    const guild = client.guilds.cache.get(settings.guildId);
    if (!guild) continue; // bot was removed from this server

    const cutoff = new Date(Date.now() - settings.reminderHours * 60 * 60 * 1000);

    const overdue = await Betslip.find(
      {
        guildId: settings.guildId,
        status: STATUS.PENDING,
        createdTo: cutoff,
        reminded: false,
      },
      { order: 'asc' },
    );

    if (!overdue.length) continue;

    // One message per capper rather than one per slip.
    const byCapper = new Map();
    for (const bet of overdue) {
      if (!byCapper.has(bet.capperId)) byCapper.set(bet.capperId, []);
      byCapper.get(bet.capperId).push(bet);
    }

    for (const [capperId, bets] of byCapper) {
      const delivered = await notify(client, { guild, settings, capperId, bets });

      // Mark either way: a capper with closed DMs and no channel configured
      // should not be retried every half hour forever.
      await Betslip.markReminded(bets.map((bet) => bet.id));

      if (delivered) reminded += 1;
    }
  }

  if (reminded) logger.info(`Reminded ${reminded} ${fmt.plural(reminded, 'capper')} about pending picks`);
  return { guilds: configs.length, reminded };
}

/** Start the periodic sweep. Returns a stop function. */
function start(client) {
  const run = () => {
    sweep(client).catch((error) => logger.error('Sweep failed:', error.message));
  };

  // Give the gateway a moment to populate the guild cache before the first run.
  const initial = setTimeout(run, 60_000);
  const interval = setInterval(run, SWEEP_INTERVAL_MS);
  initial.unref?.();
  interval.unref?.();

  logger.info(`Reminder sweep scheduled every ${SWEEP_INTERVAL_MS / 60000} minutes`);

  return () => {
    clearTimeout(initial);
    clearInterval(interval);
  };
}

module.exports = { start, sweep, reminderEmbed, SWEEP_INTERVAL_MS };
