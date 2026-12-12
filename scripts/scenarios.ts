export const scenarios: Array<[string, string, string[]]> = [
  [
    'Retry',
    'When the order service times out, then we retry the same request. Make sure we never charge the customer twice. Keep the existing database schema.',
    ['Idempotency'],
  ],
  [
    'Visual',
    'The numbers in the price column keep moving sideways every time the dashboard refreshes. Can you keep them lined up, without changing the font?',
    ['Tabular numerals'],
  ],
  [
    'Early',
    'If I hit jump a hair before landing I want the character to jump as soon as their feet touch the floor.',
    ['Jump buffering'],
  ],
  [
    'Late',
    'In our platformer, let me jump for about 100 milliseconds after I walk off a ledge. Do not change the height of the jump.',
    ['Coyote time'],
  ],
  [
    'Settings',
    'The preferences screen is a lot to take in. I want the common controls up front and the advanced stuff tucked away until people need it.',
    ['Progressive disclosure'],
  ],
  [
    'Old API',
    'We are moving from the legacy service to a new API. Can we move over one route at a time and leave the rest running on the old system? Please only propose a plan.',
    ['Strangler fig pattern'],
  ],
  [
    'Double',
    'I want the like count to go up immediately when I tap, even before the server responds. If the save fails, put it back. Also make sure that a retry cannot add two likes.',
    ['Optimistic UI', 'Idempotency'],
  ],
  [
    'Types',
    'Right now a form can be loading and also a success and an error at the same time. Change the types so those combinations cannot be constructed in the first place.',
    ['Make impossible states unrepresentable'],
  ],
  ['No jargon', 'Could you pick up milk and bread on the way home? I will be back by 6.', []],
  ['Vague', 'Make the project better. I am not sure what’s wrong yet.', []],
  [
    'ASR confusion',
    'If two workers pick up the same job, we need item potency and an audit log, no extra database calls.',
    ['Idempotency'],
  ],
  ['Counterexample', 'Please change the button label to "Retry". Do not change how the requests work.', []],
  [
    'Verification',
    'Take the existing implementation as the trusted reference and compare the new parser against it. I need every byte of output to match.',
    ['Test oracle', 'Bit-for-bit identical'],
  ],
  [
    'Latency',
    'I want the interface to feel fast even if the network still takes the same amount of time. Do not change the backend.',
    ['Perceived latency'],
  ],
  [
    'Research',
    'Please explain why an earlier search sometimes finishes after a later one and overwrites the newer results. Do not edit any code.',
    ['Race condition'],
  ],
  [
    'Rejection',
    'I do not want to display the new values before the server confirms the change. Wait for the response.',
    [],
  ],
  [
    'Actual game term',
    'My game inventory has a health potion with a low item potency, make the tooltip explain it.',
    [],
  ],
  [
    'Intentional repeats',
    'If the same coupon is entered twice, I actually want it to apply the discount twice. Do not block duplicate coupons.',
    [],
  ],
  ['Message', 'Please text Jamie that I’m running ten minutes late but I am on my way.', []],
  ['Post', 'Write a post for X about how I want to try making a game this weekend. Keep it short.', []],
  [
    'Staged release',
    'I want to release it to 2 percent of users first, observe errors and only then expand to the rest.',
    ['Canary release'],
  ],
  [
    'Filter',
    'If the person types quickly in the filter just wait until they stop for 250 milliseconds before making that API call. Leave every other search box alone.',
    ['Debounce'],
  ],
  [
    'Large list',
    'Let’s render a really long list of cards by only drawing the rows that are visible on screen, plus a few above and below it for scrolling.',
    ['List virtualization'],
  ],
]
