/**
 * One source of truth for how to enable every integration row. Client-safe: this file contains no
 * secret values, only public environment variable NAMES, provider console links and setup steps.
 *
 * `id` is the row id used by components/Integrations.tsx. `provider` is the health-check id accepted by
 * POST /api/integrations/test (a row can share a provider, e.g. TikTok video + TikTok publishing).
 *
 * Keep the env arrays exact: they are what the UI shows when a row is in the "Needs keys" state.
 */
export type Setup = {
  provider: string;
  /** Exact environment variable names this integration reads. */
  env: string[];
  /** Provider console where the user creates the credential. */
  console: string;
  consoleLabel: string;
  /** Ordered, concrete steps. Short imperative lines. */
  steps: string[];
  /** Free tier / billing reality, so nobody starts a surprise bill. */
  tier: string;
  /** Who can supply the keys when the signed-in user cannot. */
  ask?: string;
};

export const DEFAULT_ASK = 'Ask the workspace owner (the person who can change environment variables in this Vercel project) to add the keys, then redeploy.';

export const SETUP = {
  github: {
    provider: 'github', env: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'SESSION_SECRET'],
    console: 'https://github.com/settings/developers', consoleLabel: 'GitHub → Developer settings → OAuth Apps',
    steps: ['Create an OAuth App (New OAuth App).', 'Set the callback URL to APP_URL/api/github/callback.', 'Copy the Client ID and Client Secret into the deployment.', 'Restart, then press Connect here.'],
    tier: 'Free. GitHub OAuth Apps cost nothing; the repo scope only touches repositories you own.',
  },
  vercel: {
    provider: 'vercel', env: ['VERCEL_CLIENT_ID', 'VERCEL_CLIENT_SECRET', 'VERCEL_INTEGRATION_SLUG', 'SESSION_SECRET'],
    console: 'https://vercel.com/dashboard/integrations', consoleLabel: 'Vercel → Integrations console',
    steps: ['Create an integration in the Vercel Integrations console.', 'Set the redirect URL to APP_URL/api/vercel/callback.', 'Add the Client ID, Client Secret and integration slug to the deployment.', 'Restart, then press Connect here.'],
    tier: 'Free to create. Deploys use the connected account’s plan and quota.',
  },
  ai: {
    provider: 'ai', env: ['NVIDIA_API_KEY'],
    console: 'https://build.nvidia.com/', consoleLabel: 'NVIDIA → API keys',
    steps: ['Create an API key at build.nvidia.com (NVIDIA NIM).', 'Add NVIDIA_API_KEY to the deployment and redeploy; /api/status shows the answering model. NVIDIA_MODEL overrides the default Nemotron chain.', 'Alternatives: INCEPTION_API_KEY (Mercury), GEMINI_API_KEY, or any OpenAI-compatible provider via AI_API_KEY + AI_BASE_URL + AI_MODEL. Explicit AI_API_KEY wins, then NVIDIA, then Inception, then Gemini.'],
    tier: 'NVIDIA NIM has a free developer tier with rate limits; production use is pay-per-token / enterprise. Chains are short so one run does not fan out across models.',
  },
  stripe: {
    provider: 'stripe', env: ['STRIPE_SECRET_KEY', 'STRIPE_PRICE_ID'],
    console: 'https://dashboard.stripe.com/apikeys', consoleLabel: 'Stripe → Developers → API keys',
    steps: ['Copy the secret key (test mode first) into STRIPE_SECRET_KEY.', 'Create a recurring price and put its id in STRIPE_PRICE_ID.', 'Add STRIPE_WEBHOOK_SECRET and SUPABASE_SERVICE_ROLE_KEY so paid plans sync to profiles.', 'Restart. Billing works from the Billing view with no extra connect step.'],
    tier: 'Stripe charges per transaction; test-mode keys are free.',
  },
  google: {
    provider: 'google', env: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET'],
    console: 'https://console.cloud.google.com/apis/credentials', consoleLabel: 'Google Cloud → APIs & Services → Credentials',
    steps: ['Create (or pick) a Google Cloud project, then enable the Search Console API, the Google Analytics Admin API and the Google Analytics Data API.', 'Configure the OAuth consent screen (External). While the app is in Testing, refresh tokens expire after 7 days: publish the app or reconnect weekly.', 'Create an OAuth client of type Web application. Add the authorised redirect URI APP_URL/api/google/callback.', 'Copy the Client ID and Client Secret into GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.', 'Restart, then press Connect here and approve the read-only scopes.'],
    tier: 'Free. Search Console and GA4 APIs have no charge; the OAuth consent screen is free.',
    ask: 'Ask whoever owns the Google Cloud project; only that account can create the OAuth client.',
  },
  youtubeUpload: {
    provider: 'youtubeUpload', env: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET'],
    console: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', consoleLabel: 'Google Cloud → YouTube Data API v3',
    steps: ['Enable the YouTube Data API v3 on the same Google Cloud project as the Search Console/GA4 client.', 'Reuse the existing OAuth client and redirect URI.', 'Press Add YouTube here so the grant is extended with the youtube.upload scope.', 'Unaudited apps can only upload as private until Google verifies the app.'],
    tier: 'Free. YouTube Data API has a daily quota; upload requests consume some of it.',
    ask: DEFAULT_ASK,
  },
  pagespeed: {
    provider: 'pagespeed', env: ['PAGESPEED_API_KEY'],
    console: 'https://console.cloud.google.com/apis/credentials', consoleLabel: 'Google Cloud → Credentials (optional key)',
    steps: ['Works with no key at low volume on Google’s shared quota.', 'Optional: enable PageSpeed Insights API and add PAGESPEED_API_KEY to avoid shared-quota 429s.'],
    tier: 'Free. The shared quota is not guaranteed; a project key raises it.',
  },
  grounded: {
    provider: 'grounded', env: ['PERPLEXITY_API_KEY'],
    console: 'https://www.perplexity.ai/settings/api', consoleLabel: 'Perplexity → API settings',
    steps: ['Create a Perplexity API key for Sonar search-grounded answers.', 'Add PERPLEXITY_API_KEY.', 'Alternative: an OpenRouter key via AI_API_KEY with an :online model gives the same grounded answers.'],
    tier: 'Pay per request. Checks run once per AI-visibility run, not per page load.',
  },
  search: {
    provider: 'search', env: ['SERPER_API_KEY'],
    console: 'https://serper.dev/api-key', consoleLabel: 'Serper → API key',
    steps: ['Create a Serper key for Google results (recommended; already used in production).', 'Add SERPER_API_KEY. Brave works too via BRAVE_SEARCH_API_KEY.', 'With neither key, keyless public search is used at low volume.'],
    tier: 'Serper includes a free starter credit allowance, then pay per search. Brave has a limited monthly free tier.',
  },
  youtubeSearch: {
    provider: 'youtubeSearch', env: ['YOUTUBE_API_KEY'],
    console: 'https://console.cloud.google.com/apis/credentials', consoleLabel: 'Google Cloud → Credentials (API key)',
    steps: ['Enable the YouTube Data API v3.', 'Create an API key (no OAuth needed) and add YOUTUBE_API_KEY.'],
    tier: 'Free daily quota of 10,000 units; a creator search costs about 100 units.',
  },
  xsearch: {
    provider: 'xsearch', env: ['X_BEARER_TOKEN'],
    console: 'https://developer.x.com/en/portal/dashboard', consoleLabel: 'X Developer Portal → Projects & Apps',
    steps: ['Create an X developer app with recent-search access.', 'Copy the app-only Bearer Token into X_BEARER_TOKEN.'],
    tier: 'X API is paid above the small free/basic allowance; recent search is the cheapest endpoint.',
  },
  reddit: {
    provider: 'reddit', env: ['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET'],
    console: 'https://www.reddit.com/prefs/apps', consoleLabel: 'Reddit → Apps → create another app',
    steps: ['Create a "script" app at reddit.com/prefs/apps.', 'Add REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET.', 'Without keys, anonymous search is attempted but Reddit often blocks it.'],
    tier: 'Free. OAuth app-only tokens are rate limited per client.',
  },
  media: {
    provider: 'media', env: ['REPLICATE_API_TOKEN', 'FAL_KEY'],
    console: 'https://replicate.com/account/api-tokens', consoleLabel: 'Replicate → API tokens',
    steps: ['Create a Replicate API token (or a fal key: FAL_KEY).', 'Add REPLICATE_API_TOKEN (or FAL_KEY).', 'MEDIA_PROVIDER selects the provider when both are present.'],
    tier: 'Pay per generation. Replicate and fal bill per second/model call; there is no flat subscription.',
  },
  'avatar:heygen': {
    provider: 'heygen', env: ['HEYGEN_API_KEY', 'HEYGEN_AVATAR_ID'],
    console: 'https://app.heygen.com/settings?nav=API', consoleLabel: 'HeyGen → Settings → API',
    steps: ['Copy the HeyGen API key.', 'Pick an avatar in HeyGen and copy its avatar id into HEYGEN_AVATAR_ID.', 'Optionally set HEYGEN_VOICE_ID.'],
    tier: 'Paid subscription or credits; video generation is metered.',
  },
  'avatar:synthesia': {
    provider: 'synthesia', env: ['SYNTHESIA_API_KEY', 'SYNTHESIA_AVATAR'],
    console: 'https://app.synthesia.io/#/account/api', consoleLabel: 'Synthesia → Account → API keys',
    steps: ['Copy the Synthesia API key.', 'Pick an avatar and set SYNTHESIA_AVATAR.', 'Leave SYNTHESIA_TEST=1 while testing so videos do not use paid credits.'],
    tier: 'Paid plan; test videos are watermarked and do not consume credits.',
  },
  'avatar:creatify': {
    provider: 'creatify', env: ['CREATIFY_API_ID', 'CREATIFY_API_KEY', 'CREATIFY_CREATOR_ID'],
    console: 'https://creatify.ai', consoleLabel: 'Creatify dashboard → API',
    steps: ['Copy the Creatify API id and key.', 'Set CREATIFY_CREATOR_ID to the creator you want to use.'],
    tier: 'Paid credits per lip-sync video.',
  },
  'avatar:did': {
    provider: 'did', env: ['DID_API_KEY', 'DID_SOURCE_URL'],
    console: 'https://studio.d-id.com/account-settings', consoleLabel: 'D-ID Studio → Account settings',
    steps: ['Copy the D-ID API key.', 'Set DID_SOURCE_URL to a public https portrait, or pass a portrait per run.'],
    tier: 'Paid credits per talk.',
  },
  'avatar:omnihuman': {
    provider: 'fal', env: ['FAL_KEY'],
    console: 'https://fal.ai/dashboard/keys', consoleLabel: 'fal → API keys',
    steps: ['Create a fal key and add FAL_KEY.', 'OmniHuman needs a portrait image plus our generated voiceover.'],
    tier: 'Pay per second of generated video.',
  },
  'avatar:latentsync': {
    provider: 'fal', env: ['FAL_KEY'],
    console: 'https://fal.ai/dashboard/keys', consoleLabel: 'fal → API keys',
    steps: ['Create a fal key and add FAL_KEY.', 'LatentSync needs a source video of the presenter plus our voiceover.'],
    tier: 'Pay per second of generated video.',
  },
  'avatar:sadtalker': {
    provider: 'fal', env: ['FAL_KEY'],
    console: 'https://fal.ai/dashboard/keys', consoleLabel: 'fal → API keys',
    steps: ['Create a fal key and add FAL_KEY.', 'SadTalker needs a portrait image plus our voiceover.'],
    tier: 'Pay per second of generated video.',
  },
  'tts:gemini': {
    provider: 'tts:gemini', env: ['GEMINI_API_KEY'],
    console: 'https://aistudio.google.com/apikey', consoleLabel: 'Google AI Studio → API keys',
    steps: ['Create a Google AI Studio key and add GEMINI_API_KEY.', 'This is the free voice option; captions are estimated from the script.'],
    tier: 'Free tier with daily limits; audio generation counts against the model quota.',
  },
  'tts:elevenlabs': {
    provider: 'elevenlabs', env: ['ELEVENLABS_API_KEY'],
    console: 'https://elevenlabs.io/app/settings/api-keys', consoleLabel: 'ElevenLabs → API keys',
    steps: ['Copy an ElevenLabs API key.', 'Optional: set ELEVENLABS_VOICE_ID and ELEVENLABS_MODEL.'],
    tier: 'Free tier includes a monthly character allowance, then paid plans.',
  },
  'tts:openai': {
    provider: 'openai', env: ['OPENAI_API_KEY'],
    console: 'https://platform.openai.com/api-keys', consoleLabel: 'OpenAI → API keys',
    steps: ['Create an OpenAI key and add OPENAI_API_KEY.', 'OPENAI_BASE_URL and OPENAI_TTS_MODEL are optional overrides.'],
    tier: 'Pay per character of generated speech.',
  },
  'video:meta_page': {
    provider: 'facebook', env: ['FACEBOOK_PAGE_ID', 'FACEBOOK_PAGE_TOKEN'],
    console: 'https://developers.facebook.com/tools/explorer/', consoleLabel: 'Meta Graph API Explorer',
    steps: ['Create a Meta app and get a Page access token with pages_manage_posts.', 'Add FACEBOOK_PAGE_ID and FACEBOOK_PAGE_TOKEN.', 'Uploads are unpublished by default.'],
    tier: 'Free API calls; Facebook page video hosting is free.',
  },
  'video:meta_ads': {
    provider: 'meta', env: ['META_AD_ACCOUNT_ID', 'META_ADS_TOKEN'],
    console: 'https://developers.facebook.com/apps/', consoleLabel: 'Meta for Developers → Apps',
    steps: ['Create a Business app with Marketing API access.', 'Add META_AD_ACCOUNT_ID and a long-lived META_ADS_TOKEN for the system user.', 'Alternatively connect Meta Ads from the Paid ads section and let OAuth store the token per workspace.'],
    tier: 'Free API calls; ad spend is billed by Meta only when a campaign is published.',
  },
  'video:tiktok': {
    provider: 'tiktok', env: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'SESSION_SECRET'],
    console: 'https://developers.tiktok.com/apps/', consoleLabel: 'TikTok for Developers → Apps',
    steps: ['Connect TikTok in Social publishing (one-click OAuth, video.upload scope) — uploads then go to the TikTok inbox as drafts.', 'Alternatively add TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET and TIKTOK_REFRESH_TOKEN manually; a raw TIKTOK_ACCESS_TOKEN also works but expires after 24 hours.', 'Unaudited apps can only post SELF_ONLY (private).'],
    tier: 'Free API. Audit by TikTok is required for public posting.',
  },
  'video:youtube': {
    provider: 'youtubeUpload', env: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET'],
    console: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', consoleLabel: 'Google Cloud → YouTube Data API v3',
    steps: ['Enable the YouTube Data API.', 'Connect Google here with the YouTube upload scope.', 'Unaudited apps upload as private.'],
    tier: 'Free within the daily YouTube API quota.',
  },
  'social:x': {
    provider: 'x', env: ['X_CLIENT_ID', 'SESSION_SECRET'],
    console: 'https://developer.x.com/en/portal/dashboard', consoleLabel: 'X Developer Portal → Apps',
    steps: ['Create an X developer app with write access (paid API tier) and enable OAuth 2.0 user authentication.', 'Set the callback URI to APP_URL/api/oauth/x/callback and the website URL to APP_URL.', 'Add X_CLIENT_ID to the deployment (X_CLIENT_SECRET too for a confidential client; a public client works with PKCE alone).', 'Redeploy, then press Connect here. Scopes requested: tweet.read, tweet.write, users.read, offline.access — the refresh token keeps the connection alive.'],
    tier: 'X API posting is paid above the free allowance.',
  },
  'social:linkedin': {
    provider: 'linkedin', env: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET', 'SESSION_SECRET'],
    console: 'https://www.linkedin.com/developers/apps', consoleLabel: 'LinkedIn Developers → My apps',
    steps: ['Create a LinkedIn app, verify it with a company Page, and add the "Share on LinkedIn" and "Sign In with LinkedIn using OpenID Connect" products.', 'Add the authorised redirect URL APP_URL/api/oauth/linkedin/callback.', 'Add LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET to the deployment, redeploy, then press Connect here. Scopes: openid, profile, w_member_social.', 'Member tokens last about 60 days and LinkedIn only issues refresh tokens to approved partners — reconnect when the row says expired.'],
    tier: 'Free with an approved LinkedIn developer app.',
  },
  'social:threads': {
    provider: 'threads', env: ['THREADS_APP_ID', 'THREADS_APP_SECRET', 'SESSION_SECRET'],
    console: 'https://developers.facebook.com/apps/', consoleLabel: 'Meta for Developers → Threads API',
    steps: ['Create a Meta app with the "Access the Threads API" use case and add the threads_basic and threads_content_publish permissions.', 'In the Threads use-case settings, add the redirect URI APP_URL/api/oauth/threads/callback (exact match).', 'Copy the Threads App ID and Threads App Secret (not the Facebook app id/secret) into THREADS_APP_ID and THREADS_APP_SECRET, redeploy, then press Connect here.', 'Until Meta app review approves threads_content_publish, only accounts with a role or tester invite on the app can connect. Long-lived tokens (60 days) auto-refresh.'],
    tier: 'Free API.',
  },
  'social:bluesky': {
    provider: 'bluesky', env: ['BLUESKY_HANDLE', 'BLUESKY_APP_PASSWORD'],
    console: 'https://bsky.app/settings/app-passwords', consoleLabel: 'Bluesky → Settings → App passwords',
    steps: ['Create an app password.', 'Add BLUESKY_HANDLE (e.g. name.bsky.social) and BLUESKY_APP_PASSWORD.', 'BLUESKY_PDS is optional for a self-hosted PDS.'],
    tier: 'Free.',
  },
  'social:facebook': {
    provider: 'facebook', env: ['META_APP_ID', 'META_APP_SECRET', 'SESSION_SECRET'],
    console: 'https://developers.facebook.com/apps/', consoleLabel: 'Meta for Developers → Facebook Login',
    steps: ['Use the same Meta app as Meta Ads: add Facebook Login and put APP_URL/api/oauth/meta-social/callback in Valid OAuth Redirect URIs.', 'Save META_APP_ID and META_APP_SECRET in the Meta app credentials section above, or in the deployment env.', 'Press Connect here and grant pages_show_list, pages_read_engagement and pages_manage_posts, choosing the Page to publish to.', 'pages_manage_posts needs Meta App Review before people without a role on the app can connect. This grant is separate from the Meta Ads connection.'],
    tier: 'Free API calls.',
  },
  'social:instagram': {
    provider: 'instagram', env: ['META_APP_ID', 'META_APP_SECRET', 'SESSION_SECRET'],
    console: 'https://developers.facebook.com/apps/', consoleLabel: 'Meta for Developers → Instagram Graph API',
    steps: ['Link the Instagram professional account to a Facebook Page in Meta Business settings.', 'Connect Facebook Page + Instagram here (same one-click grant, scopes instagram_basic and instagram_content_publish) and pick the Page linked to the Instagram account.', 'instagram_content_publish needs Meta App Review before people without a role on the app can connect.', 'Instagram posts need a public JPEG URL.'],
    tier: 'Free API.',
  },
  'social:tiktok': {
    provider: 'tiktok', env: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'SESSION_SECRET'],
    console: 'https://developers.tiktok.com/apps/', consoleLabel: 'TikTok for Developers → Apps',
    steps: ['Create a TikTok app with Login Kit (web) and the Content Posting API; register the redirect URI APP_URL/api/oauth/tiktok/callback (https, no query string).', 'Approve the user.info.basic and video.upload scopes on the app, add TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET to the deployment, redeploy, then press Connect here.', 'That grant sends video drafts to the TikTok inbox. Direct posting needs the video.publish scope approved by TikTok: then set TIKTOK_SCOPES=user.info.basic,video.upload,video.publish and reconnect.', 'Unaudited apps can only post SELF_ONLY (private); public direct posting needs the TikTok Content Posting audit, and URL posting needs a verified domain.'],
    tier: 'Free API; public posting needs the TikTok audit.',
  },
  'cms:wordpress': {
    provider: 'wordpress', env: ['WORDPRESS_URL', 'WORDPRESS_USER', 'WORDPRESS_APP_PASSWORD'],
    console: 'https://wordpress.org/documentation/article/application-passwords/', consoleLabel: 'WordPress → Users → Application Passwords',
    steps: ['Add WORDPRESS_URL (https://your-site.com) and WORDPRESS_USER.', 'Create an application password in the WordPress profile and add it as WORDPRESS_APP_PASSWORD.', 'Articles are always created as drafts.'],
    tier: 'Free; application passwords ship with WordPress 5.6+.',
  },
  'cms:ghost': {
    provider: 'ghost', env: ['GHOST_URL', 'GHOST_ADMIN_API_KEY'],
    console: 'https://ghost.org/docs/admin-api/', consoleLabel: 'Ghost Admin → Integrations',
    steps: ['Create a Custom Integration in Ghost Admin.', 'Add GHOST_URL and the Admin API key (id:secret) as GHOST_ADMIN_API_KEY.', 'Articles are created as drafts.'],
    tier: 'Free; included with Ghost hosting.',
  },
  'cms:webflow': {
    provider: 'webflow', env: ['WEBFLOW_TOKEN', 'WEBFLOW_COLLECTION_ID'],
    console: 'https://webflow.com/dashboard', consoleLabel: 'Webflow → Apps & integrations → API access',
    steps: ['Create an API token with CMS write access.', 'Add WEBFLOW_TOKEN and the target collection id.', 'Optionally set WEBFLOW_BODY_FIELD and WEBFLOW_SUMMARY_FIELD.', 'Items are created as drafts.'],
    tier: 'Requires a Webflow plan that includes the CMS API.',
  },
  'cms:sanity': {
    provider: 'sanity', env: ['SANITY_PROJECT_ID', 'SANITY_DATASET', 'SANITY_TOKEN'],
    console: 'https://www.sanity.io/manage', consoleLabel: 'Sanity → Manage → API tokens',
    steps: ['Create an API token with write access.', 'Add SANITY_PROJECT_ID, SANITY_DATASET and SANITY_TOKEN.', 'SANITY_DOC_TYPE is optional (default: post).', 'Documents are created as drafts.'],
    tier: 'Free developer tier; usage-based above it.',
  },
  'cms:hubspot': {
    provider: 'hubspot', env: ['HUBSPOT_TOKEN', 'HUBSPOT_BLOG_ID'],
    console: 'https://app.hubspot.com/private-apps', consoleLabel: 'HubSpot → Private apps',
    steps: ['Create a private app with the blog content scopes.', 'Add HUBSPOT_TOKEN and the blog id as HUBSPOT_BLOG_ID.', 'Posts are created as DRAFT.'],
    tier: 'Blog API is available on HubSpot content plans.',
  },
  'cms:wix': {
    provider: 'wix', env: ['WIX_API_KEY', 'WIX_SITE_ID', 'WIX_MEMBER_ID'],
    console: 'https://manage.wix.com/account/api-keys', consoleLabel: 'Wix → Account → API keys',
    steps: ['Create an API key and note the site id.', 'Add WIX_API_KEY, WIX_SITE_ID and a WIX_MEMBER_ID (the blog author).', 'Draft posts are created through the Wix Blog API.'],
    tier: 'Requires a Wix plan with the Blog app.',
  },
  'cms:medium': {
    provider: 'medium', env: ['MEDIUM_TOKEN'],
    console: 'https://medium.com/me/settings', consoleLabel: 'Medium → Settings → Integration tokens',
    steps: ['Medium stopped issuing new integration tokens; existing tokens still work.', 'Add an existing token as MEDIUM_TOKEN.', 'Posts are created as drafts.'],
    tier: 'Free while existing tokens remain valid.',
  },
  'notify:telegram': {
    provider: 'telegram', env: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'],
    console: 'https://t.me/BotFather', consoleLabel: 'Telegram → @BotFather',
    steps: ['Create a bot with @BotFather and copy its token.', 'Send /start to the bot from your account, then get your chat id (the getUpdates response).', 'Add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.'],
    tier: 'Free.',
  },
  'notify:whatsapp': {
    provider: 'whatsapp', env: ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_TO'],
    console: 'https://developers.facebook.com/apps/', consoleLabel: 'Meta for Developers → WhatsApp',
    steps: ['Enable the WhatsApp Cloud API in a Meta app.', 'Add WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID.', 'Set WHATSAPP_TO to the recipient number in international format.', 'Outside the 24-hour window, Meta requires a template message.'],
    tier: 'Free tier for service conversations; per-message pricing otherwise.',
  },
  meta: {
    provider: 'meta', env: ['META_APP_ID', 'META_APP_SECRET', 'SESSION_SECRET'],
    console: 'https://developers.facebook.com/apps/', consoleLabel: 'Meta for Developers → Apps',
    steps: ['Create a Business app and add the Marketing API.', 'Set the OAuth redirect URI to APP_URL/api/meta/callback.', 'Add META_APP_ID and META_APP_SECRET, then connect with Facebook in the Paid ads section.'],
    tier: 'Free API calls; ad spend is billed by Meta only when a campaign is published.',
  },
} satisfies Record<string, Setup>;

export type SetupId = keyof typeof SETUP;

/** Checklist priority: the next best action when several rows are unconfigured. */
export const SETUP_PRIORITY: SetupId[] = ['google', 'github', 'vercel', 'ai', 'stripe', 'search', 'media', 'notify:telegram', 'social:x', 'cms:wordpress'];

export const setupOf = (id: string): Setup | undefined => (SETUP as Record<string, Setup>)[id];
