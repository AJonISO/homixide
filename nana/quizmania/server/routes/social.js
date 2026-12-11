'use strict';
const social = require('../services/social');
const scoring = require('../services/scoring');
const { jsonBody } = require('../http/core');
const { t, validate } = require('../http/validate');
const { requireUser, limit, created } = require('../app');

module.exports = (r) => {
  r.get('/api/v1/friends', requireUser, (ctx) => social.friends(ctx.user.id));
  r.post('/api/v1/friends/requests', requireUser, limit('friend-request', 60, 3600000), async (ctx) => {
    const { userId } = validate({ userId: t.int({ required: true, min: 1 }) }, await jsonBody(ctx));
    return social.request(ctx.user.id, userId);
  });
  r.post('/api/v1/friends/requests/:id/accept', requireUser, (ctx) => social.respond(ctx.user.id, ctx.params.id, true));
  r.post('/api/v1/friends/requests/:id/decline', requireUser, (ctx) => social.respond(ctx.user.id, ctx.params.id, false));
  r.delete('/api/v1/friends/:id', requireUser, (ctx) => { social.remove(ctx.user.id, ctx.params.id); return { removed: true }; });

  r.get('/api/v1/challenges', requireUser, (ctx) => social.challenges(ctx.user.id));
  r.post('/api/v1/challenges', requireUser, limit('challenge', 30, 3600000), async (ctx) => {
    const b = validate({
      opponentId: t.int({ required: true, min: 1, label: 'Friend' }), bankId: t.int({ required: true, min: 1, label: 'Question bank' }), topicIds: t.array(t.int({ min: 1 }), { max: 50 }),
      questionCount: t.int({ required: true, min: 5, max: 50, label: 'Number of questions' }), durationMinutes: t.int({ required: true, min: 1, max: 120, label: 'Duration' }),
    }, await jsonBody(ctx));
    return created(social.createChallenge(ctx.user.id, b));
  });
  r.post('/api/v1/challenges/:id/accept', requireUser, (ctx) => social.respondChallenge(ctx.user.id, ctx.params.id, true));
  r.post('/api/v1/challenges/:id/decline', requireUser, (ctx) => social.respondChallenge(ctx.user.id, ctx.params.id, false));

  r.get('/api/v1/leaderboard', requireUser, (ctx) => {
    const scope = ['global', 'friends'].includes(ctx.query.get('scope')) ? ctx.query.get('scope') : 'global';
    const period = ['week', 'month', 'all'].includes(ctx.query.get('period')) ? ctx.query.get('period') : 'all';
    const bankId = Number(ctx.query.get('bankId')) || null;
    const page = Math.max(1, Number(ctx.query.get('page')) || 1);
    return { ...scoring.leaderboard(ctx.user.id, { scope, period, bankId, limit: 25, offset: (page - 1) * 25 }), page, pageSize: 25 };
  });
};
