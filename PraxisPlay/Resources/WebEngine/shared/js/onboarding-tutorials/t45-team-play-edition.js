/* T45: Praxis Play Team Edition & Split the Room — runs on team_play/host.html
   Host multi-desk Red vs Blue agency competitions or Split the Room decision-tree activities from one console. */

(function () {
  window.ONBOARDING_TUTORIAL_CONFIGS = window.ONBOARDING_TUTORIAL_CONFIGS || {};

  window.ONBOARDING_TUTORIAL_CONFIGS['team-play-edition'] = {
    slug: 'team-play-edition',
    title: 'Praxis Play Team Edition Console',
    page: 'team_play/host.html',
    requires: ['game-types'],
    steps: [
      {
        target: '#main-content',
        title: 'Team Edition Host Console',
        content: '<p>Welcome to <strong>Praxis Play Team Edition</strong>. Run collaborative multi-desk agency competitions (<strong>Brief Relay</strong>) or live classroom branching discussions (<strong>Split the Room</strong>).</p>'
      },
      {
        target: '#hostStage',
        title: 'Three-Stage Live Progression',
        content: '<p>Track your session cleanly across <strong>1. Set up</strong> (room configuration), <strong>2. Live</strong> (Red vs. Blue round progression and timers), and <strong>3. Wrap up</strong> (debrief and takeaways).</p>'
      },
      {
        target: '#c-case, #app',
        title: 'Choose Client Brief or Decision Case',
        content: '<p>Select a multi-desk client brief or Split the Room prompt, set round timing and access mode (open room, password, or course enrollment), and generate your room code and projector QR display.</p>'
      },
      {
        target: '#create, #app',
        title: 'Projector & Live Facilitation',
        content: '<p>Click <strong>Create room</strong> to launch the live lobby, open the classroom projector window, balance Red and Blue desk assignments, and debrief client fit scores after every round.</p>'
      }
    ]
  };
})();
