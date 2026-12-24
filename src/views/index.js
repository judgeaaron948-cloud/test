'use strict';

/** Every interactive view (lib/views.js). Loading this registers them all. */
module.exports = {
  profile: require('./profile'),
  leaderboard: require('./leaderboard'),
  recap: require('./recap'),
  form: require('./form'),
  compare: require('./compare'),
  history: require('./history'),
  pending: require('./pending'),
  roster: require('./roster'),
  status: require('./status'),
  odds: require('./odds'),
  settings: require('./settings'),
};
