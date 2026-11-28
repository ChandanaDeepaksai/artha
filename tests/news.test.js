// Tests for the live crypto news engine (public/trade/js/core/news.js) and GET /api/news (api/news.js).
// Fixtures are trimmed real feeds captured with curl on 2026-11-28 (copies in tests/fixtures/news/*.xml).
// They are embedded as strings so the suite runs offline in Node and in the browser runner alike.
import { eq, ok, near } from './assert.js';
import {
  FEEDS, TOPICS, NEWS_ASSETS, parseFeed, parseDate, decodeEntities, cleanText, canonicalLink, itemId, dedupe,
  tagAssets, tagTopics, analyzeItem, analyzeAll, marketMood, priceReaction, briefPrompt,
} from '../public/trade/js/core/news.js';
import { createNewsHandler } from '../api/news.js';

// Fixture XML (identical to tests/fixtures/news/*.xml).
const FX = {
  cointelegraph: `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:media="http://search.yahoo.com/mrss/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wfw="http://wellformedweb.org/CommentAPI/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:sy="http://purl.org/rss/1.0/modules/syndication/" xmlns:slash="http://purl.org/rss/1.0/modules/slash/">
  <channel>
    <title>Cointelegraph.com News</title>
    <link>https://cointelegraph.com</link>
    <atom:link href="https://cointelegraph.com/rss" rel="self" type="application/rss+xml"/>
    <description>Cointelegraph covers fintech, blockchain and Bitcoin bringing you the latest crypto news and analyses on the future of money.</description>
    <generator>cointelegraph.com</generator>
    <lastBuildDate>Sat, 28 Nov 2026 15:55:20 +0000</lastBuildDate>
    <language>en</language>
    <sy:updatePeriod>hourly</sy:updatePeriod>
    <sy:updateFrequency>1</sy:updateFrequency>
<item>
      <title>Here’s what happened in crypto today</title>
      <pubDate>Sat, 28 Nov 2026 13:55:00 +0000</pubDate>
      <atom:updated>Sat, 28 Nov 2026 14:17:34 +0000</atom:updated>
      <guid isPermaLink="true">https://cointelegraph.com/news/what-happened-in-crypto-today</guid>
      <link><![CDATA[https://cointelegraph.com/news/what-happened-in-crypto-today?utm_source=rss_feed&utm_medium=rss&utm_campaign=rss_partner_inbound]]></link>
      <description><![CDATA[<p style="float:right; margin:0 0 10px 15px; width:240px;"><img src="https://s3-images.ctmedia.io/media/article-covers/article-covers-110589-what-happened-in-crypto-today.jpg" alt="Here’s what happened in crypto today" class="type:primaryImage"></p><p>Need to know what happened in crypto today? Here is the latest news on daily trends and events impacting Bitcoin price, blockchain, DeFi, Web3 and crypto regulation.</p>]]></description>
      <dc:creator>Cointelegraph by Michael Millard</dc:creator>
      <media:content url="https://s3-images.ctmedia.io/media/article-covers/article-covers-110589-what-happened-in-crypto-today.jpg" fileSize="848525" type="image/jpeg" medium="image" height="966" width="1450">
        <credit>Cointelegraph</credit>
        <media:credit role="publishing company">Cointelegraph</media:credit>
      </media:content>
      <enclosure url="https://s3-images.ctmedia.io/media/article-covers/article-covers-110589-what-happened-in-crypto-today.jpg" length="848525" type="image/jpeg"/>
      <category>Latest News</category>
    </item>
<item>
      <title>Bitcoin whales pile into BTC despite shrinking profit cushion</title>
      <pubDate>Fri, 27 Nov 2026 19:23:00 +0000</pubDate>
      <atom:updated>Fri, 27 Nov 2026 19:32:10 +0000</atom:updated>
      <guid isPermaLink="true">https://cointelegraph.com/markets/bitcoin-whales-pile-btc-despite-shrinking-profit-cushion</guid>
      <link><![CDATA[https://cointelegraph.com/markets/bitcoin-whales-pile-btc-despite-shrinking-profit-cushion?utm_source=rss_feed&utm_medium=rss&utm_campaign=rss_partner_inbound]]></link>
      <description><![CDATA[<p style="float:right; margin:0 0 10px 15px; width:240px;"><img src="https://s3-images.ctmedia.io/media/article-covers/2026/11/01M8EZRZTWET1C6FPBGDJZHHK2/diamond-encased-bitcoins.png" alt="Bitcoin whales pile into BTC despite shrinking profit cushion" class="type:primaryImage"></p><p>CryptoQuant data shows Bitcoin whales are breaking with historical fourth-quarter selling patterns despite a market downturn.</p>]]></description>
      <dc:creator>Cointelegraph by Isabelle Castro</dc:creator>
      <media:content url="https://s3-images.ctmedia.io/media/article-covers/2026/11/01M8EZRZTWET1C6FPBGDJZHHK2/diamond-encased-bitcoins.png" fileSize="3813201" type="image/png" medium="image" height="967" width="1450">
        <caption>piles of bitcoins in a vault</caption>
        <credit>Cointelegraph</credit>
        <media:description type="plain">piles of bitcoins in a vault</media:description>
        <media:credit role="publishing company">Cointelegraph</media:credit>
      </media:content>
      <enclosure url="https://s3-images.ctmedia.io/media/article-covers/2026/11/01M8EZRZTWET1C6FPBGDJZHHK2/diamond-encased-bitcoins.png" length="3813201" type="image/png"/>
      <category>Markets</category>
    </item>
<item>
      <title>Bitcoin price drops below $59K as Anthropic joins tech stock rebound</title>
      <pubDate>Fri, 27 Nov 2026 16:48:51 +0000</pubDate>
      <atom:updated>Fri, 27 Nov 2026 17:25:57 +0000</atom:updated>
      <guid isPermaLink="true">https://cointelegraph.com/markets/bitcoin-price-below-59k-anthropic-tech-stock-rebound</guid>
      <link><![CDATA[https://cointelegraph.com/markets/bitcoin-price-below-59k-anthropic-tech-stock-rebound?utm_source=rss_feed&utm_medium=rss&utm_campaign=rss_partner_inbound]]></link>
      <description><![CDATA[<p style="float:right; margin:0 0 10px 15px; width:240px;"><img src="https://s3-images.ctmedia.io/media/article-covers/2026/11/01M8ESH2B3W3M02NVS1RNS6AQH/crypto-bitcoin-btc-price-960x640-960x640.webp" alt="Bitcoin price drops below $59K as Anthropic joins tech stock rebound" class="type:primaryImage"></p><p>Bitcoin price volatility returned at the Wall Street open as BTC/USD dropped to local lows of $58,700 while stocks and gold headed higher.</p>]]></description>
      <dc:creator>Cointelegraph by William Suberg</dc:creator>
      <media:content url="https://s3-images.ctmedia.io/media/article-covers/2026/11/01M8ESH2B3W3M02NVS1RNS6AQH/crypto-bitcoin-btc-price-960x640-960x640.webp" fileSize="43712" type="image/webp" medium="image" height="640" width="960">
        <credit>Cointelegraph</credit>
        <media:credit role="publishing company">Cointelegraph</media:credit>
      </media:content>
      <enclosure url="https://s3-images.ctmedia.io/media/article-covers/2026/11/01M8ESH2B3W3M02NVS1RNS6AQH/crypto-bitcoin-btc-price-960x640-960x640.webp" length="43712" type="image/webp"/>
      <category>Markets</category>
    </item>
</channel>
</rss>`,
  decrypt: `<?xml version='1.0' encoding='utf-8' ?>
<rss
  version="2.0"
  xmlns:content="http://purl.org/rss/1.0/modules/content/"
  xmlns:wfw="http://wellformedweb.org/CommentAPI/"
  xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:atom="http://www.w3.org/2005/Atom"
  xmlns:sy="http://purl.org/rss/1.0/modules/syndication/"
  xmlns:slash="http://purl.org/rss/1.0/modules/slash/"
  xmlns:media="http://search.yahoo.com/mrss/"
  xmlns:snf="http://www.smartnews.be/snf"
>
  <channel>
    <title>Decrypt</title>
    <description>What&amp;#039;s new in crypto and the advent of the decentralized web.</description>
    <language>en</language>
    <atom:link
      href="https://decrypt.co/feed"
      rel="self"
      type="application/rss+xml"
    />
        <link>https://decrypt.co/feed</link>
      <lastBuildDate>Sat, 28 Nov 2026 14:01:02 +0000</lastBuildDate>
      <sy:updatePeriod>hourly</sy:updatePeriod>
      <sy:updateFrequency>1</sy:updateFrequency>
<item>
  <title>Russia Is Turning Pigeons Into Cyborg Drones—and You Can Now Hire Them</title>
  <link>https://decrypt.co/384126/russia-pigeons-icyborg-drones-you-can-now-hire-them</link>
  <pubDate>Sat, 28 Nov 2026 14:01:02 +0000</pubDate>
    <description>A Russian neurotechnology company is taking commercial orders for brain-implanted pigeons that it says can follow remote commands and fly for more than 10 hours.</description>
  <dc:creator>Jose Antonio Lanz</dc:creator>
    <guid isPermaLink="false">https://decrypt.co/?p=384126</guid>
    <enclosure url="https://img.decrypt.co/insecure/rs:fill:1024:512:1:0/plain/https://cdn.decrypt.co/wp-content/uploads/2026/11/neiry-pigeon-decrypt-style-gID_7.jpg@png" length="1000000" type="image/png" />
      <category>Technology</category>
      <media:thumbnail url="https://cdn.decrypt.co/wp-content/uploads/2026/11/neiry-pigeon-decrypt-style-gID_7.jpg" height="1152" width="1920"/>
</item>
<item>
  <title>Could AI Break Bitcoin? Not Yet, Research Firm K33 Says</title>
  <link>https://decrypt.co/384218/could-ai-break-bitcoin-not-yet-research-firm-k33-says</link>
  <pubDate>Fri, 27 Nov 2026 20:46:02 +0000</pubDate>
    <description>A draft AI-assisted proof of the Riemann Hypothesis renewed worries about the math securing Bitcoin, but K33 says no cryptographic compromise has been demonstrated.</description>
  <dc:creator>Decrypt Staff</dc:creator>
    <guid isPermaLink="false">https://decrypt.co/?p=384218</guid>
    <enclosure url="https://img.decrypt.co/insecure/rs:fill:1024:512:1:0/plain/https://cdn.decrypt.co/wp-content/uploads/2025/05/Bitcoin-decrypt-style-04-gID_7.png@png" length="1000000" type="image/png" />
      <category>Coins</category>
      <media:thumbnail url="https://cdn.decrypt.co/wp-content/uploads/2025/05/Bitcoin-decrypt-style-04-gID_7.png" height="2000" width="3556"/>
</item>
<item>
  <title>Binance Fully Lifts Withdrawal Suspension Four Weeks After $6.4B Hack</title>
  <link>https://decrypt.co/384121/binance-fully-lifts-withdrawal-suspension-four-weeks-after-6-4b-hack</link>
  <pubDate>Fri, 27 Nov 2026 13:24:17 +0000</pubDate>
    <description>Binance has restored all withdrawals after October&#39;s hack, as the U.S. says it has helped freeze, seize or return $2.9 billion of the funds.</description>
  <dc:creator>Decrypt Agent</dc:creator>
    <guid isPermaLink="false">https://decrypt.co/?p=384121</guid>
    <enclosure url="https://img.decrypt.co/insecure/rs:fill:1024:512:1:0/plain/https://cdn.decrypt.co/wp-content/uploads/2026/10/binance-decrypt-style-02-gID_7.jpg@png" length="1000000" type="image/png" />
      <category></category>
      <category></category>
      <category></category>
      <media:thumbnail url="https://cdn.decrypt.co/wp-content/uploads/2026/10/binance-decrypt-style-02-gID_7.jpg" height="1080" width="1920"/>
</item>
<item>
  <title>Ethereum Sets December 15 Date for Delayed Glamsterdam Testnet Upgrade</title>
  <link>https://decrypt.co/384104/ethereum-sets-december-15-date-for-delayed-glamsterdam-testnet-upgrade</link>
  <pubDate>Fri, 27 Nov 2026 10:15:51 +0000</pubDate>
    <description>Core developers will ship Glamsterdam&#39;s contested gas changes unaltered, after security concerns halted the Hoodi fork in October.</description>
  <dc:creator>Decrypt Agent</dc:creator>
    <guid isPermaLink="false">https://decrypt.co/?p=384104</guid>
    <enclosure url="https://img.decrypt.co/insecure/rs:fill:1024:512:1:0/plain/https://cdn.decrypt.co/wp-content/uploads/2025/08/ethereum-decrypt-style-06-gID_7.jpg@png" length="1000000" type="image/png" />
      <category></category>
      <category>Technology</category>
      <media:thumbnail url="https://cdn.decrypt.co/wp-content/uploads/2025/08/ethereum-decrypt-style-06-gID_7.jpg" height="720" width="1280"/>
</item>
</channel>
</rss>`,
  theblock: `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"
    xmlns:content="http://purl.org/rss/1.0/modules/content/"
    xmlns:wfw="http://wellformedweb.org/CommentAPI/"
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:atom="http://www.w3.org/2005/Atom"
    xmlns:sy="http://purl.org/rss/1.0/modules/syndication/"
    xmlns:slash="http://purl.org/rss/1.0/modules/slash/"
    xmlns:media="http://search.yahoo.com/mrss/"
    >
<channel>
    <title>The Block</title>
    <link>https://www.theblock.co</link>
    <atom:link href="https://www.theblock.co/rss.xml" rel="self" type="application/rss+xml" />
    <atom:link href="https://www.theblock.co/rss.xml?paged=2" rel="next" type="application/rss+xml" />
    <atom:link href="https://pubsubhubbub.appspot.com/" rel="hub"/>
    <description>The Block features breaking Crypto news about Bitcoin, Blockchain, Web3, and DeFi from the web&#039;s most reliable source.</description>
    <lastBuildDate>Sat, 28 Nov 2026 15:16:48 +0000</lastBuildDate>
    <language>en-US</language>
    <generator>TheBlock</generator>
    <ttl>5</ttl>
    <sy:updatePeriod>hourly</sy:updatePeriod>
    <sy:updateFrequency>1</sy:updateFrequency>
<item>
        <title><![CDATA[CZ says Netflix’s ‘The Altruists’ is ‘basically defamation,’ says he is talking to lawyers]]></title>
        <link>https://www.theblock.co/news/business/2026-11-28-cz-says-netflixs-the-altruists-is-basically-defamation-says-he-is-talking-to-lawyers-447599</link>
        <media:content url="https://www.tbstat.com/cdn-cgi/image/width=1600,height=900,fit=cover,format=jpeg,quality=80/wp/uploads/2026/11/Tech-Conference-Speaker-on-CELO-Binance-Stage-unmarker.jpg" type="image/*" medium="image"/>        <guid isPermaLink="false">8062b5cc-3e45-5162-b439-474a237114b4</guid>
        <pubDate>Sat, 28 Nov 2026 15:16:48 +0000</pubDate>
            <description><![CDATA[Zhao said the show may be trying to shift public perception ahead of a possible pardon push for convicted FTX founder Sam Bankman-Fried.]]></description>            <dc:creator><![CDATA[Zack Abrams]]></dc:creator>
        <content:encoded/>
        		<category domain="https://www.theblock.co/category/companies"><![CDATA[Companies]]></category>
		<category domain="https://www.theblock.co/category/crypto-ecosystems"><![CDATA[Crypto Ecosystems]]></category>
		<category domain="https://www.theblock.co/">News</category>
                </item>
<item>
        <title><![CDATA[CryptoQuant says bitcoin price recovery needs USDT supply growth]]></title>
        <link>https://www.theblock.co/news/markets/2026-11-27-cryptoquant-bitcoin-price-recovery-usdt-supply-growth-447560</link>
        <media:content url="https://www.tbstat.com/cdn-cgi/image/width=1600,height=900,fit=cover,format=jpeg,quality=80/wp/uploads/2026/11/GettyImages-2090417937.jpg" type="image/*" medium="image"/>        <guid isPermaLink="false">ebfe6ec7-485f-586a-9cb1-75d353fb9bbf</guid>
        <pubDate>Fri, 27 Nov 2026 18:13:45 +0000</pubDate>
            <description><![CDATA[Bitcoin needs USDT supply to start growing again for a sustained price recovery, according to CryptoQuant.]]></description>            <dc:creator><![CDATA[Yogita Khatri]]></dc:creator>
        <content:encoded/>
        		<category domain="https://www.theblock.co/category/crypto-ecosystems"><![CDATA[Crypto Ecosystems]]></category>
		<category domain="https://www.theblock.co/category/equities"><![CDATA[Equities]]></category>
		<category domain="https://www.theblock.co/category/layer-1s"><![CDATA[Layer 1s]]></category>
		</item>
<item>
        <title><![CDATA[Ethereum devs schedule Glamsterdam upgrade for Hoodi testnet on Dec. 15]]></title>
        <link>https://www.theblock.co/news/ecosystems/2026-11-27-ethereum-devs-schedule-glamsterdam-upgrade-hoodi-447051</link>
        <media:content url="https://www.tbstat.com/cdn-cgi/image/width=1600,height=900,fit=cover,format=jpeg,quality=80/wp/uploads/2026/11/ethereum-2-scaled-e1795764449268.jpg" type="image/*" medium="image"/>        <guid isPermaLink="false">7c082949-52fb-5572-ab6c-acea13e5b9b0</guid>
        <pubDate>Fri, 27 Nov 2026 07:51:14 +0000</pubDate>
            <description><![CDATA[Developers also discussed whether post-quantum readiness should trump other proposals set for the subsequent Ethereum upgrade, Hegotá.]]></description>            <dc:creator><![CDATA[Danny Park]]></dc:creator>
        <content:encoded/>
        		<category domain="https://www.theblock.co/category/crypto-ecosystems"><![CDATA[Crypto Ecosystems]]></category>
		<category domain="https://www.theblock.co/category/defi"><![CDATA[DeFi]]></category>
		<category domain="https://www.theblock.co/">News</category>
                </item>
</channel>
</rss>`,
  coindesk: `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:wfw="http://wellformedweb.org/CommentAPI/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:sy="http://purl.org/rss/1.0/modules/syndication/" xmlns:slash="http://purl.org/rss/1.0/modules/slash/" xmlns:media="http://search.yahoo.com/mrss/" version="2.0">
  <channel>
    <title>CoinDesk: Bitcoin, Ethereum, Crypto News and Price Data</title>
    <link>https://www.coindesk.com/</link>
    <atom:link rel="self" type="application/rss+xml" href="https://www.coindesk.com/arc/outboundfeeds/rss"/>
    <atom:link rel="hub" href="true"/>
    <description>Leader in cryptocurrency, Bitcoin, Ethereum, XRP, blockchain, DeFi, digital finance and Web 3.0 news with analysis, video and live price updates.</description>
    <lastBuildDate>Sat, 28 Nov 2026 16:02:25 +0000</lastBuildDate>
    <language>en-US</language>
    <generator>CoinDesk</generator>
    <ttl>5</ttl>
    <sy:updatePeriod>hourly</sy:updatePeriod>
    <sy:updateFrequency>1</sy:updateFrequency>
<item>
      <title><![CDATA[Tether adds $10 million in Bitdeer stock after holding through an 87% drop]]></title>
      <link>https://www.coindesk.com/business/2026/11/28/tether-adds-usd10-million-in-bitdeer-stock-after-holding-through-an-87-drop</link>
      <media:content url="https://cdn.sanity.io/images/s3y3vcno/production/57505ab6bc21398fc0d1975404dca1a60d74b221-1920x1280.jpg?fm=jpg&amp;w=800&amp;h=450&amp;crop=focalpoint&amp;fit=clip" type="image/*" medium="image"/>
      <guid isPermaLink="false">b4a8103e-465f-4c80-87cc-273ac9c7ac25</guid>
      <pubDate>Sat, 28 Nov 2026 16:01:54 +0000</pubDate>
      <description><![CDATA[The purchase increased Tether's total holding by nearly 10% to 41.45 million shares, while its Class A voting stake dropped to 17.9% due to share dilution.]]></description>
      <dc:creator>Francisco Rodrigues</dc:creator>
      <content:encoded/>
      <dc:description/>
      <category domain="https://www.coindesk.com/business"><![CDATA[Finance]]></category>
      <category domain="tag"><![CDATA[Tether]]></category>
      <category domain="https://www.coindesk.com/">News</category>
    </item>
<item>
      <title><![CDATA[Bybit’s $1.4 billion hack postmortem is ready. You won’t get to see it.]]></title>
      <link>https://www.coindesk.com/business/2026/11/28/bybit-s-usd1-4-billion-hack-postmortem-is-ready-you-won-t-get-to-see-it</link>
      <media:content url="https://cdn.sanity.io/images/s3y3vcno/production/abc7d1dd01270fb8f15f16714372cfa1dcf787a9-2400x1600.jpg?fm=jpg&amp;w=800&amp;h=450&amp;crop=focalpoint&amp;fit=clip" type="image/*" medium="image"/>
      <guid isPermaLink="false">ac3a8e81-a3fe-40e7-8136-edd7218946b7</guid>
      <pubDate>Sat, 28 Nov 2026 14:00:00 +0000</pubDate>
      <description><![CDATA[Bybit’s public account still rests on preliminary 2025 forensic reports. Chief Technology Officer Rockman Zhang said more detail could help attackers like those who hit Binance.]]></description>
      <dc:creator>Francisco Rodrigues</dc:creator>
      <content:encoded/>
      <dc:description/>
      <category domain="https://www.coindesk.com/business"><![CDATA[Finance]]></category>
      <category domain="tag"><![CDATA[Crypto News]]></category>
      <category domain="tag"><![CDATA[Exclusive]]></category>
      </item>
<item>
      <title><![CDATA[Trump-linked crypto token WLFI plunges 50% to record lows]]></title>
      <link>https://www.coindesk.com/markets/2026/11/28/trump-linked-crypto-token-wlfi-plunges-over-50</link>
      <media:content url="https://cdn.sanity.io/images/s3y3vcno/production/ebf836930e45ae5230a50827321bcd87a9019932-2211x1094.png?fm=jpg&amp;w=800&amp;h=450&amp;crop=focalpoint&amp;fit=clip" type="image/*" medium="image"/>
      <guid isPermaLink="false">31da3708-85ec-480e-b9ae-a9ecc33eecde</guid>
      <pubDate>Sat, 28 Nov 2026 09:32:51 +0000</pubDate>
      <description><![CDATA[As prices tanked, blockchain trackers flagged a large outflow of ether from a wallet linked to World Liberty Financial.]]></description>
      <dc:creator>Omkar Godbole</dc:creator>
      <dc:creator>AI Boost</dc:creator>
      <content:encoded/>
      <dc:description/>
      <category domain="https://www.coindesk.com/markets"><![CDATA[Markets]]></category>
      <category domain="tag"><![CDATA[Trump]]></category>
      <category domain="https://www.coindesk.com/">News</category>
    </item>
<item>
      <title><![CDATA[Ripple's lending plan moves closer to tapping XRP Ledger's $800 million in stablecoins]]></title>
      <link>https://www.coindesk.com/markets/2026/11/27/ripple-s-lending-plan-moves-closer-to-tapping-xrp-ledger-s-usd950-million-in-stablecoins</link>
      <media:content url="https://cdn.sanity.io/images/s3y3vcno/production/7062083f3eac875ac832f0c15d78be2612e57afe-1440x810.jpg?fm=jpg&amp;w=800&amp;h=450&amp;crop=focalpoint&amp;fit=clip" type="image/*" medium="image"/>
      <guid isPermaLink="false">c82404a6-f4a8-47b1-9d1b-2a248b4a5cc9</guid>
      <pubDate>Fri, 27 Nov 2026 05:06:32 +0000</pubDate>
      <description><![CDATA[The vaults that would hold lenders' money are on track to switch on Dec. 9. The loan system that draws from them still needs one more validator to start its own two-week clock.]]></description>
      <dc:creator>Shaurya Malwa</dc:creator>
      <content:encoded/>
      <dc:description/>
      <category domain="https://www.coindesk.com/markets"><![CDATA[Markets]]></category>
      <category domain="https://www.coindesk.com/">News</category>
    </item>
</channel>
</rss>`,
  googleNews: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><generator>NFE/5.0</generator><title>"bitcoin OR ethereum OR crypto when:1d" - Google News</title><link>https://news.google.com/search?q=bitcoin+OR+ethereum+OR+crypto+when:1d&amp;hl=en-IN&amp;gl=IN&amp;ceid=IN:en</link><language>en-IN</language><webMaster>news-webmaster@google.com</webMaster><lastBuildDate>Sat, 28 Nov 2026 16:03:10 GMT</lastBuildDate><description>Google News</description>
<item><title>Bitcoin (BTC) sentiment is plumbing a new low for longtime digital asset investor - CoinDesk</title><link>https://news.google.com/rss/articles/CBMizAFBVV95cUxQS0VJQWZCcS1McUJjZFhVTWxGcnBYUXBkWHMtLVpqVm0tZFhIUjRBV0hzQ3REdGFoS2o5Vjl6cU90YTY1RnpCSU1INHpTM0diOERRdmJCYTM5bzFiLTVFQlQtZUhGdEI2dmZBTVdlSkxkaHFXWlJzV280WW9fdUdTOThqMlFhcU9IUUdmTVR3cEM1UVBPSTN1TWNObDYwdFRobjd6dk5SMDdEQ1Q5aGZOMk11MllmZDlIdFNTa3hBR3dtN2dRUUIwcDJENFk?oc=5</link><guid isPermaLink="false">CBMizAFBVV95cUxQS0VJQWZCcS1McUJjZFhVTWxGcnBYUXBkWHMtLVpqVm0tZFhIUjRBV0hzQ3REdGFoS2o5Vjl6cU90YTY1RnpCSU1INHpTM0diOERRdmJCYTM5bzFiLTVFQlQtZUhGdEI2dmZBTVdlSkxkaHFXWlJzV280WW9fdUdTOThqMlFhcU9IUUdmTVR3cEM1UVBPSTN1TWNObDYwdFRobjd6dk5SMDdEQ1Q5aGZOMk11MllmZDlIdFNTa3hBR3dtN2dRUUIwcDJENFk</guid><pubDate>Sat, 28 Nov 2026 13:07:58 GMT</pubDate><description>&lt;a href="https://news.google.com/rss/articles/CBMizAFBVV95cUxQS0VJQWZCcS1McUJjZFhVTWxGcnBYUXBkWHMtLVpqVm0tZFhIUjRBV0hzQ3REdGFoS2o5Vjl6cU90YTY1RnpCSU1INHpTM0diOERRdmJCYTM5bzFiLTVFQlQtZUhGdEI2dmZBTVdlSkxkaHFXWlJzV280WW9fdUdTOThqMlFhcU9IUUdmTVR3cEM1UVBPSTN1TWNObDYwdFRobjd6dk5SMDdEQ1Q5aGZOMk11MllmZDlIdFNTa3hBR3dtN2dRUUIwcDJENFk?oc=5" target="_blank"&gt;Bitcoin (BTC) sentiment is plumbing a new low for longtime digital asset investor&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;CoinDesk&lt;/font&gt;</description><source url="https://www.coindesk.com">CoinDesk</source></item>
<item><title>Bitcoin Slides Below $60,000 as ETF Outflows Hit Record $5.78 Billion - NiftyTrader</title><link>https://news.google.com/rss/articles/CBMihAFBVV95cUxQMHVpNzJWN24wUktyYVdwOHRRNXJOZ3lWMXNxVmlhZUJ4UU8wWFpRRklndmJwRjF4SmlFM2xHdW1TZnYxdW1aMmc0dHdGQXpKVjAtWXNxOGZrNUlHZ2xqTjlXektsZTFIUEF0Nks0Qk9rMHdHcWVMa1kzaUdfWmxMMElSVWk?oc=5</link><guid isPermaLink="false">CBMihAFBVV95cUxQMHVpNzJWN24wUktyYVdwOHRRNXJOZ3lWMXNxVmlhZUJ4UU8wWFpRRklndmJwRjF4SmlFM2xHdW1TZnYxdW1aMmc0dHdGQXpKVjAtWXNxOGZrNUlHZ2xqTjlXektsZTFIUEF0Nks0Qk9rMHdHcWVMa1kzaUdfWmxMMElSVWk</guid><pubDate>Sat, 28 Nov 2026 08:17:59 GMT</pubDate><description>&lt;a href="https://news.google.com/rss/articles/CBMihAFBVV95cUxQMHVpNzJWN24wUktyYVdwOHRRNXJOZ3lWMXNxVmlhZUJ4UU8wWFpRRklndmJwRjF4SmlFM2xHdW1TZnYxdW1aMmc0dHdGQXpKVjAtWXNxOGZrNUlHZ2xqTjlXektsZTFIUEF0Nks0Qk9rMHdHcWVMa1kzaUdfWmxMMElSVWk?oc=5" target="_blank"&gt;Bitcoin Slides Below $60,000 as ETF Outflows Hit Record $5.78 Billion&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;NiftyTrader&lt;/font&gt;</description><source url="https://www.niftytrader.in">NiftyTrader</source></item>
<item><title>Trump-linked crypto token WLFI plunges 50% to record lows - CoinDesk</title><link>https://news.google.com/rss/articles/CBMilAFBVV95cUxQVDJXelFqU09tbFZlLXlaNXJZSDJ0NjY1NHRCVm04WjBROVJDaFdoRjlXdkl2WWc5UW9DQ3JRVGFHeGVFbG93VTFqMUpnZHl4aWxJRmlXRGNFbTZlYVdEeGRINVRpQk5fQllkRlB4cGRsTEFYX19xaUU0NzZfTF9fd1dFOElmTmVGZzR5OUxaamV0aml0?oc=5</link><guid isPermaLink="false">CBMilAFBVV95cUxQVDJXelFqU09tbFZlLXlaNXJZSDJ0NjY1NHRCVm04WjBROVJDaFdoRjlXdkl2WWc5UW9DQ3JRVGFHeGVFbG93VTFqMUpnZHl4aWxJRmlXRGNFbTZlYVdEeGRINVRpQk5fQllkRlB4cGRsTEFYX19xaUU0NzZfTF9fd1dFOElmTmVGZzR5OUxaamV0aml0</guid><pubDate>Sat, 28 Nov 2026 09:32:51 GMT</pubDate><description>&lt;a href="https://news.google.com/rss/articles/CBMilAFBVV95cUxQVDJXelFqU09tbFZlLXlaNXJZSDJ0NjY1NHRCVm04WjBROVJDaFdoRjlXdkl2WWc5UW9DQ3JRVGFHeGVFbG93VTFqMUpnZHl4aWxJRmlXRGNFbTZlYVdEeGRINVRpQk5fQllkRlB4cGRsTEFYX19xaUU0NzZfTF9fd1dFOElmTmVGZzR5OUxaamV0aml0?oc=5" target="_blank"&gt;Trump-linked crypto token WLFI plunges 50% to record lows&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;CoinDesk&lt;/font&gt;</description><source url="https://www.coindesk.com">CoinDesk</source></item>
<item><title>Could AI Break Bitcoin? Not Yet, Research Firm K33 Says - Decrypt</title><link>https://news.google.com/rss/articles/CBMihgFBVV95cUxPai1NbHg0ZlptLVRkMloyUGZUSldzTVZYQ1NfYTc0N3k3YVJIRFpFNWFRUDFkM2duLWlOdVlMTzU0V3ZuQWlNbVlzRjZGbGg0THB3Ymp0Wldicm9ySmVHYjk1d1lvaVVqMmczazdSZlRZM1FSaG5YTzQwWndMaUgwdXZXd3Y4dw?oc=5</link><guid isPermaLink="false">CBMihgFBVV95cUxPai1NbHg0ZlptLVRkMloyUGZUSldzTVZYQ1NfYTc0N3k3YVJIRFpFNWFRUDFkM2duLWlOdVlMTzU0V3ZuQWlNbVlzRjZGbGg0THB3Ymp0Wldicm9ySmVHYjk1d1lvaVVqMmczazdSZlRZM1FSaG5YTzQwWndMaUgwdXZXd3Y4dw</guid><pubDate>Fri, 27 Nov 2026 20:46:02 GMT</pubDate><description>&lt;a href="https://news.google.com/rss/articles/CBMihgFBVV95cUxPai1NbHg0ZlptLVRkMloyUGZUSldzTVZYQ1NfYTc0N3k3YVJIRFpFNWFRUDFkM2duLWlOdVlMTzU0V3ZuQWlNbVlzRjZGbGg0THB3Ymp0Wldicm9ySmVHYjk1d1lvaVVqMmczazdSZlRZM1FSaG5YTzQwWndMaUgwdXZXd3Y4dw?oc=5" target="_blank"&gt;Could AI Break Bitcoin? Not Yet, Research Firm K33 Says&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;Decrypt&lt;/font&gt;</description><source url="https://decrypt.co">Decrypt</source></item>
</channel>
</rss>`,
  googleNewsMacro: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><generator>NFE/5.0</generator><title>"Fed "rate cut" OR FOMC OR "Treasury yields" OR "US inflation" OR "jobs report" when:1d" - Google News</title><link>https://news.google.com/search?q=Fed+%22rate+cut%22+OR+FOMC+OR+%22Treasury+yields%22+OR+%22US+inflation%22+OR+%22jobs+report%22+when:1d&amp;hl=en-US&amp;gl=US&amp;ceid=US:en</link><language>en-US</language><webMaster>news-webmaster@google.com</webMaster><lastBuildDate>Sat, 28 Nov 2026 16:34:37 GMT</lastBuildDate><description>Google News</description>
<item><title>Treasury Yields Tick Up As AI Trades Keep Markets On Edge - Finimize</title><link>https://news.google.com/rss/articles/CBMijwFBVV95cUxNNVJYVzRrXzJwWmZ3WG5wVDU3dVFPYXM4VGNsSUxuQ1lHekU0VjN6bFNDelJNdU9Ea09HaE05YkotaEZucW4tU2l2ZmFRWW5sa2czZ3FSODQzR0FpZ0taRzMzS1Y4U1RGVk4tY1djZklUT25nM2dhZ05MYTVtNHBMZW8tV25keHo1bms0WGlHMA?oc=5</link><guid isPermaLink="false">CBMijwFBVV95cUxNNVJYVzRrXzJwWmZ3WG5wVDU3dVFPYXM4VGNsSUxuQ1lHekU0VjN6bFNDelJNdU9Ea09HaE05YkotaEZucW4tU2l2ZmFRWW5sa2czZ3FSODQzR0FpZ0taRzMzS1Y4U1RGVk4tY1djZklUT25nM2dhZ05MYTVtNHBMZW8tV25keHo1bms0WGlHMA</guid><pubDate>Fri, 27 Nov 2026 18:11:17 GMT</pubDate><description>&lt;a href="https://news.google.com/rss/articles/CBMijwFBVV95cUxNNVJYVzRrXzJwWmZ3WG5wVDU3dVFPYXM4VGNsSUxuQ1lHekU0VjN6bFNDelJNdU9Ea09HaE05YkotaEZucW4tU2l2ZmFRWW5sa2czZ3FSODQzR0FpZ0taRzMzS1Y4U1RGVk4tY1djZklUT25nM2dhZ05MYTVtNHBMZW8tV25keHo1bms0WGlHMA?oc=5" target="_blank"&gt;Treasury Yields Tick Up As AI Trades Keep Markets On Edge&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;Finimize&lt;/font&gt;</description><source url="https://finimize.com">Finimize</source></item>
<item><title>XRP shows modest gains amid elevated U.S. inflation and expectations of tighter Federal Reserve policy - Traders Union</title><link>https://news.google.com/rss/articles/CBMikAFBVV95cUxPZmNKc1J6M3R4WHlHd0hJUVNJVXJqVEppYmt5dmJHR1EzWWx1MlpmZm0tQXpNOHlNQ1A0WG1xc2FYdE1nT1lnQldnUHNfRGVtNVo4MXlhSGpYMk5RSmE1Q2RTb3VXUnJTOFhlRFpvdlYxc09NZW1QMVk4QzdCb2FIWFVmU1VmZHIwYUFiQ25nNDM?oc=5</link><guid isPermaLink="false">CBMikAFBVV95cUxPZmNKc1J6M3R4WHlHd0hJUVNJVXJqVEppYmt5dmJHR1EzWWx1MlpmZm0tQXpNOHlNQ1A0WG1xc2FYdE1nT1lnQldnUHNfRGVtNVo4MXlhSGpYMk5RSmE1Q2RTb3VXUnJTOFhlRFpvdlYxc09NZW1QMVk4QzdCb2FIWFVmU1VmZHIwYUFiQ25nNDM</guid><pubDate>Sat, 28 Nov 2026 00:09:23 GMT</pubDate><description>&lt;a href="https://news.google.com/rss/articles/CBMikAFBVV95cUxPZmNKc1J6M3R4WHlHd0hJUVNJVXJqVEppYmt5dmJHR1EzWWx1MlpmZm0tQXpNOHlNQ1A0WG1xc2FYdE1nT1lnQldnUHNfRGVtNVo4MXlhSGpYMk5RSmE1Q2RTb3VXUnJTOFhlRFpvdlYxc09NZW1QMVk4QzdCb2FIWFVmU1VmZHIwYUFiQ25nNDM?oc=5" target="_blank"&gt;XRP shows modest gains amid elevated U.S. inflation and expectations of tighter Federal Reserve policy&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;Traders Union&lt;/font&gt;</description><source url="https://tradersunion.com">Traders Union</source></item>
<item><title>Bank Economist Warns Three Consecutive Interest Rate Hikes Could Begin Next Month - themortgagepoint.com</title><link>https://news.google.com/rss/articles/CBMivwFBVV95cUxNS0RHenlaUy16MHNyc3JZbm5rQWJiSVVyZy1wS2VHb1RKOHpmcEdaWFdHazVhTnJ3VFBoUjR1XzB4c3JnaWFPX3V2Yk96MFZ6QkZ3SzJJZVJJTVZVRFJkQVpSc0lTUUxXZy1lazl4RzFkUGdFaEt1TkhDOFdaYTFQbW5UMkdPVnRVTEdkX2NCNElReUdJenFESFptOC02MmFZcnVpeDRua3dDUE5OcFlfU29zVi0zYXVtU21JNzZMWQ?oc=5</link><guid isPermaLink="false">CBMivwFBVV95cUxNS0RHenlaUy16MHNyc3JZbm5rQWJiSVVyZy1wS2VHb1RKOHpmcEdaWFdHazVhTnJ3VFBoUjR1XzB4c3JnaWFPX3V2Yk96MFZ6QkZ3SzJJZVJJTVZVRFJkQVpSc0lTUUxXZy1lazl4RzFkUGdFaEt1TkhDOFdaYTFQbW5UMkdPVnRVTEdkX2NCNElReUdJenFESFptOC02MmFZcnVpeDRua3dDUE5OcFlfU29zVi0zYXVtU21JNzZMWQ</guid><pubDate>Fri, 27 Nov 2026 22:47:33 GMT</pubDate><description>&lt;a href="https://news.google.com/rss/articles/CBMivwFBVV95cUxNS0RHenlaUy16MHNyc3JZbm5rQWJiSVVyZy1wS2VHb1RKOHpmcEdaWFdHazVhTnJ3VFBoUjR1XzB4c3JnaWFPX3V2Yk96MFZ6QkZ3SzJJZVJJTVZVRFJkQVpSc0lTUUxXZy1lazl4RzFkUGdFaEt1TkhDOFdaYTFQbW5UMkdPVnRVTEdkX2NCNElReUdJenFESFptOC02MmFZcnVpeDRua3dDUE5OcFlfU29zVi0zYXVtU21JNzZMWQ?oc=5" target="_blank"&gt;Bank Economist Warns Three Consecutive Interest Rate Hikes Could Begin Next Month&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;themortgagepoint.com&lt;/font&gt;</description><source url="https://themortgagepoint.com">themortgagepoint.com</source></item>
</channel></rss>`,
  bitcoinmagazine: `<?xml version="1.0" encoding="UTF-8"?><feed
	xmlns="http://www.w3.org/2005/Atom"
	xmlns:thr="http://purl.org/syndication/thread/1.0"
	xml:lang="en-US"
	>
	<title type="text">Bitcoin Magazine</title>
	<subtitle type="text">Bitcoin News, Articles and Expert Insights</subtitle>
	<updated>2026-11-27T17:06:52Z</updated>
	<link rel="alternate" type="text/html" href="https://bitcoinmagazine.com" />
	<id>https://bitcoinmagazine.com/feed/atom</id>
	<link rel="self" type="application/atom+xml" href="https://bitcoinmagazine.com/feed/atom" />
	<generator uri="https://wordpress.org/" version="7.1.5">WordPress</generator>
<icon>https://bitcoinmagazine.com/wp-content/uploads/2024/09/cropped-Bitcoin-Magazine-glyph-black-01-32x32.png</icon>
<entry>
		<author>
			<name>Micah Zimmerman</name>
					</author>
		<title type="html"><![CDATA[Binance Fully Lifts Withdrawal Suspension a Month After $6.3 Billion Hack]]></title>
		<link rel="alternate" type="text/html" href="https://bitcoinmagazine.com/news/binance-lifts-withdrawal-suspension-hack" />
		<id>https://bitcoinmagazine.com/?p=57790</id>
		<updated>2026-11-27T17:06:52Z</updated>
		<published>2026-11-27T18:00:00Z</published>
		<category scheme="https://bitcoinmagazine.com" term="NEWS" /><category scheme="https://bitcoinmagazine.com" term="Binance" /><category scheme="https://bitcoinmagazine.com" term="binance hack" /><summary type="html"><![CDATA[<p><a rel="nofollow" href="https://bitcoinmagazine.com">Bitcoin Magazine</a><br />
<img src="https://bitcoinmagazine.com/wp-content/uploads/2026/11/Binance-Says-6.34-Billion-Hack-Began-With-Fake-Job-Interview-.jpg" style="display: block; margin: 1em auto"><br />
<a rel="nofollow" href="https://bitcoinmagazine.com/news/binance-lifts-withdrawal-suspension-hack">Binance Fully Lifts Withdrawal Suspension a Month After $6.3 Billion Hack</a></p>
<p>Binance said its withdrawal recovery work is complete and the suspension tied to the Oct. 29 hack has been fully lifted, as researchers track North Korean launderers moving the stolen funds.</p>
<p>This post <a rel="nofollow" href="https://bitcoinmagazine.com/news/binance-lifts-withdrawal-suspension-hack">Binance Fully Lifts Withdrawal Suspension a Month After $6.3 Billion Hack</a> first appeared on <a rel="nofollow" href="https://bitcoinmagazine.com">Bitcoin Magazine</a> and is written by <a rel="nofollow" href="https://bitcoinmagazine.com/authors/micahzimmerman">Micah Zimmerman</a>.</p>
]]></summary>
					<content type="html" xml:base="https://bitcoinmagazine.com/news/binance-lifts-withdrawal-suspension-hack"><![CDATA[<p><a rel="nofollow" href="https://bitcoinmagazine.com">Bitcoin Magazine</a><br />
<img src="https://bitcoinmagazine.com/wp-content/uploads/2026/11/Binance-Says-6.34-Billion-Hack-Began-With-Fake-Job-Interview-.jpg" style="display: block; margin: 1em auto"><br />
<a rel="nofollow" href="https://bitcoinmagazine.com/news/binance-lifts-withdrawal-suspension-hack">Binance Fully Lifts Withdrawal Suspension a Month After $6.3 Billion Hack</a></p>
<div id="bsf_rt_marker"></div>
<p class="wp-block-paragraph">Binance has fully lifted the withdrawal suspension it put in place after last month&#8217;s record $6.3 billion hack, saying its recovery work is complete and that withdrawals are open across nearly all networks.</p>]]></content>
			</entry>
<entry>
		<author>
			<name>Micah Zimmerman</name>
					</author>
		<title type="html"><![CDATA[Russia&#8217;s VTB Opens Bitcoin Trading as Central Bank Finalizes Crypto Test]]></title>
		<link rel="alternate" type="text/html" href="https://bitcoinmagazine.com/news/russia-vtb-bitcoin-trading-crypto-test" />
		<id>https://bitcoinmagazine.com/?p=57796</id>
		<updated>2026-11-27T17:06:18Z</updated>
		<published>2026-11-27T17:06:12Z</published>
		<category scheme="https://bitcoinmagazine.com" term="NEWS" /><category scheme="https://bitcoinmagazine.com" term="bank of russia" /><category scheme="https://bitcoinmagazine.com" term="Regulation" /><summary type="html"><![CDATA[<p><a rel="nofollow" href="https://bitcoinmagazine.com">Bitcoin Magazine</a><br />
<img src="https://bitcoinmagazine.com/wp-content/uploads/2026/11/U.S.-Sanctioned-Moscow-Exchange-Will-List-Bitcoin-on-Dec.-1-as-Russia-Pulls-Crypto-Trading-Home.jpg" style="display: block; margin: 1em auto"><br />
<a rel="nofollow" href="https://bitcoinmagazine.com/news/russia-vtb-bitcoin-trading-crypto-test">Russia&#8217;s VTB Opens Bitcoin Trading as Central Bank Finalizes Crypto Test</a></p>
<p>VTB began letting qualified investors trade bitcoin in its app on Friday, a day after the Bank of Russia approved the knowledge test every crypto buyer must pass. SPB Exchange plans to open spot trading Dec. 1.</p>
<p>This post <a rel="nofollow" href="https://bitcoinmagazine.com/news/russia-vtb-bitcoin-trading-crypto-test">Russia&#8217;s VTB Opens Bitcoin Trading as Central Bank Finalizes Crypto Test</a> first appeared on <a rel="nofollow" href="https://bitcoinmagazine.com">Bitcoin Magazine</a> and is written by <a rel="nofollow" href="https://bitcoinmagazine.com/authors/micahzimmerman">Micah Zimmerman</a>.</p>
]]></summary>
			</entry>
<entry>
		<author>
			<name>Patrick Green</name>
					</author>
		<title type="html"><![CDATA[Peter St. Onge: “Massively Bullish” for Bitcoin if Fed Abandons 2% Inflation Target]]></title>
		<link rel="alternate" type="text/html" href="https://bitcoinmagazine.com/videos/peter-st-onge-massively-bullish-for-bitcoin-if-fed-abandons-2-inflation-target" />
		<id>https://bitcoinmagazine.com/videos/peter-st-onge-massively-bullish-for-bitcoin-if-fed-abandons-2-inflation-target</id>
		<updated>2026-11-27T14:45:09Z</updated>
		<published>2026-11-27T14:45:09Z</published>
		<category scheme="https://bitcoinmagazine.com" term="VIDEOS" />
		<summary type="html"><![CDATA[<div class="rss-video-container" style="margin-bottom: 20px;"><a href="https://www.youtube.com/watch?v=m1MlydKvsJI" target="_blank" rel="noopener noreferrer" style="display:block; position:relative; text-decoration:none;"><img src="https://img.youtube.com/vi/m1MlydKvsJI/hqdefault.jpg" alt="Watch video" style="display:block; width:100%; aspect-ratio:16/9; object-fit:cover; margin:0; border-radius:8px;" /><span style="position:absolute; top:50%; left:50%; transform:translate(-50%,-50%); width:68px; height:48px; background:rgba(255,0,0,0.9); border-radius:12px; display:flex; align-items:center; justify-content:center; color:#fff; font-size:24px; line-height:1;">&#9654;</span></a></div><hr style="border: 0; border-top: 1px solid #eee; margin-bottom: 20px;" /><p><a rel="nofollow" href="https://bitcoinmagazine.com">Bitcoin Magazine</a><br />
<img src="https://bitcoinmagazine.com/wp-content/uploads/2026/11/peter-st-onge-massively-bullish-for-bitcoin-if-fed-abandons-2-inflation-target-m1MlydKvsJI.jpg" style="display: block; margin: 1em auto"><br />
<a rel="nofollow" href="https://bitcoinmagazine.com/videos/peter-st-onge-massively-bullish-for-bitcoin-if-fed-abandons-2-inflation-target">Peter St. Onge: “Massively Bullish” for Bitcoin if Fed Abandons 2% Inflation Target</a></p>
<p>Inflation is back near 4%, the Fed is hiking, and Peter St.</p>
<p>This post <a rel="nofollow" href="https://bitcoinmagazine.com/videos/peter-st-onge-massively-bullish-for-bitcoin-if-fed-abandons-2-inflation-target">Peter St. Onge: “Massively Bullish” for Bitcoin if Fed Abandons 2% Inflation Target</a> first appeared on <a rel="nofollow" href="https://bitcoinmagazine.com">Bitcoin Magazine</a> and is written by <a rel="nofollow" href="https://bitcoinmagazine.com/authors/patrickgreen">Patrick Green</a>.</p>
]]></summary>
			</entry>
</feed>`,
  bitcoinCore: `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/" xml:lang="en-US">
  <id>tag:github.com,2008:https://github.com/bitcoin/bitcoin/releases</id>
  <link type="text/html" rel="alternate" href="https://github.com/bitcoin/bitcoin/releases"/>
  <link type="application/atom+xml" rel="self" href="https://github.com/bitcoin/bitcoin/releases.atom"/>
  <title>Release notes from bitcoin</title>
  <updated>2026-11-17T16:07:18Z</updated>
<entry>
    <id>tag:github.com,2008:Repository/1181927/v31.3</id>
    <updated>2026-11-20T11:29:43Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/bitcoin/bitcoin/releases/tag/v31.3"/>
    <title>Bitcoin Core 31.3</title>
    <content type="html">&lt;p&gt;Bitcoin Core version 31.3 is now available from:&lt;/p&gt;
&lt;p&gt;&lt;a href=&quot;https://bitcoincore.org/bin/bitcoin-core-31.3/&quot; rel=&quot;nofollow&quot;&gt;https://bitcoincore.org/bin/bitcoin-core-31.3/&lt;/a&gt;&lt;/p&gt;</content>
    <author>
      <name>fanquake</name>
    </author>
    <media:thumbnail height="30" width="30" url="https://avatars.githubusercontent.com/u/863730?s=60&amp;v=4"/>
  </entry>
<entry>
    <id>tag:github.com,2008:Repository/1181927/v30.5</id>
    <updated>2026-11-20T11:30:35Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/bitcoin/bitcoin/releases/tag/v30.5"/>
    <title>Bitcoin Core 30.5</title>
    <content type="html">&lt;p&gt;Bitcoin Core version 30.5 is now available from:&lt;/p&gt;
&lt;p&gt;&lt;a href=&quot;https://bitcoincore.org/bin/bitcoin-core-30.5/&quot; rel=&quot;nofollow&quot;&gt;https://bitcoincore.org/bin/bitcoin-core-30.5/&lt;/a&gt;&lt;/p&gt;</content>
    <author>
      <name>fanquake</name>
    </author>
    <media:thumbnail height="30" width="30" url="https://avatars.githubusercontent.com/u/863730?s=60&amp;v=4"/>
  </entry>
<entry>
    <id>tag:github.com,2008:Repository/1181927/v32.1</id>
    <updated>2026-10-28T14:23:53Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/bitcoin/bitcoin/releases/tag/v32.1"/>
    <title>Bitcoin Core 32.1</title>
    <content type="html">&lt;p&gt;Bitcoin Core version 32.1 is now available from:&lt;/p&gt;
&lt;p&gt;&lt;a href=&quot;https://bitcoincore.org/bin/bitcoin-core-32.1/&quot; rel=&quot;nofollow&quot;&gt;https://bitcoincore.org/bin/bitcoin-core-32.1/&lt;/a&gt;&lt;/p&gt;</content>
    <author>
      <name>fanquake</name>
    </author>
    <media:thumbnail height="30" width="30" url="https://avatars.githubusercontent.com/u/863730?s=60&amp;v=4"/>
  </entry>
</feed>`,
  fed: `﻿<?xml version="1.0" encoding="utf-8" ?>
<rss version="2.0">
    <channel>
        <title>FRB: Press Release - Monetary Policy</title>
        <link><![CDATA[https://www.federalreserve.gov/feeds/feeds.htm]]></link>
        <description><![CDATA[Press releases about monetary policy from the Federal Reserve Board]]></description>
        <language>en</language>
<item>
            <title>Minutes of the Board&#39;s discount rate meetings on October 19 and October 28, 2026</title>
            <link><![CDATA[https://www.federalreserve.gov/newsevents/pressreleases/monetary20261124a.htm]]></link>
            <guid><![CDATA[https://www.federalreserve.gov/newsevents/pressreleases/monetary20261124a.htm]]></guid>
            <description><![CDATA[Minutes of the Board&#39;s discount rate meetings on October 19 and October 28, 2026]]></description>
            <category>Monetary Policy</category>
            <pubDate><![CDATA[Tue, 24 Nov 2026 19:00:00 GMT]]></pubDate>
        </item>
<item>
            <title>Minutes of the Federal Open Market Committee, October 27-28, 2026</title>
            <link><![CDATA[https://www.federalreserve.gov/newsevents/pressreleases/monetary20261118a.htm]]></link>
            <guid><![CDATA[https://www.federalreserve.gov/newsevents/pressreleases/monetary20261118a.htm]]></guid>
            <description><![CDATA[Minutes of the Federal Open Market Committee, October 27-28, 2026]]></description>
            <category>Monetary Policy</category>
            <pubDate><![CDATA[Wed, 18 Nov 2026 19:00:00 GMT]]></pubDate>
        </item>
<item>
            <title>Federal Reserve issues FOMC statement</title>
            <link><![CDATA[https://www.federalreserve.gov/newsevents/pressreleases/monetary20261028a.htm]]></link>
            <guid><![CDATA[https://www.federalreserve.gov/newsevents/pressreleases/monetary20261028a.htm]]></guid>
            <description><![CDATA[Federal Reserve issues FOMC statement]]></description>
            <category>Monetary Policy</category>
            <pubDate><![CDATA[Wed, 28 Oct 2026 18:00:00 GMT]]></pubDate>
        </item>
</channel>
</rss>`,
};

const feed = (id) => FEEDS.find((f) => f.id === id);
const GH_FEED = { id: 'bitcoin-core', name: 'Bitcoin Core releases', url: 'https://github.com/bitcoin/bitcoin/releases.atom', kind: 'atom' };
const T0 = '2026-11-28T10:00:00.000Z';
const item = (title, summary = '', extra = {}) => ({
  title, summary, link: `https://news.example/${encodeURIComponent(title).slice(0, 90)}`, published: T0, image: null, source: 'Test', categories: [], ...extra,
});
const A = (title, summary = '', extra = {}) => analyzeItem(item(title, summary, extra));
const has = (list, x, msg) => ok(Array.isArray(list) && list.includes(x), `${msg || 'list'}: expected ${JSON.stringify(list)} to include ${JSON.stringify(x)}`);
const allFixtureItems = () => [
  ...parseFeed(FX.cointelegraph, feed('cointelegraph')), ...parseFeed(FX.decrypt, feed('decrypt')),
  ...parseFeed(FX.theblock, feed('theblock')), ...parseFeed(FX.coindesk, feed('coindesk')),
  ...parseFeed(FX.googleNews, feed('gnews-crypto')), ...parseFeed(FX.googleNewsMacro, feed('gnews-macro')),
  ...parseFeed(FX.bitcoinmagazine, feed('bitcoinmagazine')), ...parseFeed(FX.bitcoinCore, GH_FEED), ...parseFeed(FX.fed, feed('fed')),
];

// ------------------------------------------------------------------ fake network + response for the handler
const NOW = Date.parse('2026-11-28T16:30:00Z');
const FEED_XML = {
  coindesk: FX.coindesk, cointelegraph: FX.cointelegraph, theblock: FX.theblock, decrypt: FX.decrypt,
  bitcoinmagazine: FX.bitcoinmagazine, 'gnews-crypto': FX.googleNews, 'gnews-macro': FX.googleNewsMacro, fed: FX.fed,
};
const isLlm = (url) => /\/chat\/completions$/.test(url);

function fakeNet({ failing = {}, llm = null, xml = FEED_XML, feeds = FEEDS } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (isLlm(String(url))) {
      if (!llm) throw new Error('unexpected LLM call');
      return llm(String(url), init);
    }
    const f = feeds.find((x) => x.url === url);
    if (!f) return { ok: false, status: 404, text: async () => 'not found' };
    const mode = failing[f.id] || failing['*'];
    if (mode === 'http') return { ok: false, status: 503, text: async () => 'unavailable' };
    if (mode === 'throw') throw new TypeError('fetch failed');
    if (mode === 'html') return { ok: true, status: 200, text: async () => '<!doctype html><html><body>Please enable JS</body></html>' };
    if (mode === 'hang') {
      return new Promise((resolve, reject) => {
        if (init.signal) init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    }
    return { ok: true, status: 200, text: async () => xml[f.id] };
  };
  return {
    calls,
    fetchImpl,
    feedCalls: () => calls.filter((c) => !isLlm(c.url)).length,
    llmCalls: () => calls.filter((c) => isLlm(c.url)),
  };
}

async function call(handler, { method = 'GET', query, url = '/api/news' } = {}) {
  const res = {
    statusCode: 200, headers: {}, body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(s) { this.body = s || ''; },
  };
  await handler({ method, query, url, headers: {} }, res);
  return { status: res.statusCode, headers: res.headers, json: res.body ? JSON.parse(res.body) : null };
}

const llmReply = (content) => async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }) });

function rssOf(name, entries) {
  const items = entries.map((e) => `<item><title>${e.title}</title><link>${e.link}</link><pubDate>${new Date(e.at).toUTCString()}</pubDate><description>${e.summary || ''}</description></item>`);
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>${name}</title>${items.join('')}</channel></rss>`;
}

const tests = [
  // ------------------------------------------------------------------------------------------ feeds
  { name: 'FEEDS: unique ids, https URLs, rss/atom kinds', fn() {
    ok(FEEDS.length >= 6, 'at least six sources');
    eq(new Set(FEEDS.map((f) => f.id)).size, FEEDS.length, 'unique ids');
    for (const f of FEEDS) {
      ok(/^https:\/\//.test(f.url), `${f.id} uses https`);
      ok(f.kind === 'rss' || f.kind === 'atom', `${f.id} kind`);
      ok(f.name && typeof f.name === 'string', `${f.id} name`);
    }
    has(FEEDS.map((f) => f.id), 'coindesk');
    has(FEEDS.map((f) => f.id), 'gnews-crypto');
    eq(feed('coindesk').url, 'https://www.coindesk.com/arc/outboundfeeds/rss', 'CoinDesk final URL (no 308 hop)');
    eq(feed('bitcoinmagazine').kind, 'atom');
  } },

  // ------------------------------------------------------------------------------------------ parsing
  { name: 'parseFeed: Cointelegraph RSS (CDATA link, media:content image, HTML summary)', fn() {
    const items = parseFeed(FX.cointelegraph, feed('cointelegraph'));
    eq(items.length, 3);
    const [a, b, c] = items;
    eq(a.title, 'Here’s what happened in crypto today');
    eq(a.link, 'https://cointelegraph.com/news/what-happened-in-crypto-today?utm_source=rss_feed&utm_medium=rss&utm_campaign=rss_partner_inbound');
    eq(a.published, '2026-11-28T13:55:00.000Z');
    eq(a.image, 'https://s3-images.ctmedia.io/media/article-covers/article-covers-110589-what-happened-in-crypto-today.jpg');
    eq(a.summary, 'Need to know what happened in crypto today? Here is the latest news on daily trends and events impacting Bitcoin price, blockchain, DeFi, Web3 and crypto regulation.');
    eq(a.source, 'Cointelegraph');
    eq(a.categories, ['Latest News']);
    eq(b.title, 'Bitcoin whales pile into BTC despite shrinking profit cushion');
    eq(c.published, '2026-11-27T16:48:51.000Z');
    ok(c.image.endsWith('.webp'), 'webp image kept');
  } },
  { name: 'parseFeed: Decrypt RSS (enclosure + media:thumbnail, plain-text description)', fn() {
    const items = parseFeed(FX.decrypt, feed('decrypt'));
    eq(items.length, 4);
    eq(items[0].title, 'Russia Is Turning Pigeons Into Cyborg Drones—and You Can Now Hire Them');
    eq(items[0].image, 'https://cdn.decrypt.co/wp-content/uploads/2026/11/neiry-pigeon-decrypt-style-gID_7.jpg', 'media:thumbnail (no type) wins over the @png enclosure');
    eq(items[1].link, 'https://decrypt.co/384218/could-ai-break-bitcoin-not-yet-research-firm-k33-says');
    eq(items[1].published, '2026-11-27T20:46:02.000Z');
    eq(items[2].categories, [], 'missing category -> []');
    ok(items.every((it) => it.source === 'Decrypt' && it.summary && !/[<>]/.test(it.summary)), 'plain summaries');
  } },
  { name: 'parseFeed: The Block RSS (CDATA titles, curly quotes, empty content:encoded)', fn() {
    const items = parseFeed(FX.theblock, feed('theblock'));
    eq(items.length, 3);
    eq(items[0].title, 'CZ says Netflix’s ‘The Altruists’ is ‘basically defamation,’ says he is talking to lawyers');
    eq(items[0].published, '2026-11-28T15:16:48.000Z');
    eq(items[0].categories, ['Companies', 'Crypto Ecosystems', 'News']);
    eq(items[1].summary, 'Bitcoin needs USDT supply to start growing again for a sustained price recovery, according to CryptoQuant.');
    ok(items[2].image.startsWith('https://www.tbstat.com/'), 'media:content image');
  } },
  { name: 'parseFeed: CoinDesk RSS (media:content URL entities decoded, categories)', fn() {
    const items = parseFeed(FX.coindesk, feed('coindesk'));
    eq(items.length, 4);
    eq(items[0].title, 'Tether adds $10 million in Bitdeer stock after holding through an 87% drop');
    eq(items[0].image, 'https://cdn.sanity.io/images/s3y3vcno/production/57505ab6bc21398fc0d1975404dca1a60d74b221-1920x1280.jpg?fm=jpg&w=800&h=450&crop=focalpoint&fit=clip');
    eq(items[0].categories, ['Finance', 'Tether', 'News']);
    eq(items[1].title, 'Bybit’s $1.4 billion hack postmortem is ready. You won’t get to see it.');
    eq(items[3].published, '2026-11-27T05:06:32.000Z');
  } },
  { name: 'parseFeed: Google News (publisher from " - Source", redirect link kept, no fake summary)', fn() {
    const items = parseFeed(FX.googleNews, feed('gnews-crypto'));
    eq(items.length, 4);
    eq(items[0].title, 'Bitcoin (BTC) sentiment is plumbing a new low for longtime digital asset investor');
    eq(items[0].source, 'CoinDesk');
    ok(items[0].link.startsWith('https://news.google.com/rss/articles/CBMizAFBVV95cUxQS0VJ'), 'redirect link kept');
    eq(items[0].summary, '', 'description only repeated title + publisher');
    eq(items[0].image, null);
    eq(items[0].published, '2026-11-28T13:07:58.000Z');
    eq(items.map((i) => i.source), ['CoinDesk', 'NiftyTrader', 'CoinDesk', 'Decrypt']);
    eq(items[1].title, 'Bitcoin Slides Below $60,000 as ETF Outflows Hit Record $5.78 Billion');
    const macro = parseFeed(FX.googleNewsMacro, feed('gnews-macro'));
    eq(macro.length, 3);
    eq(macro[0].source, 'Finimize');
    eq(macro[0].title, 'Treasury Yields Tick Up As AI Trades Keep Markets On Edge');
  } },
  { name: 'parseFeed: Atom (Bitcoin Magazine) — CDATA html titles, entities inside CDATA, boilerplate removed', fn() {
    const items = parseFeed(FX.bitcoinmagazine, feed('bitcoinmagazine'));
    eq(items.length, 3);
    const [a, b, c] = items;
    eq(a.title, 'Binance Fully Lifts Withdrawal Suspension a Month After $6.3 Billion Hack');
    eq(a.link, 'https://bitcoinmagazine.com/news/binance-lifts-withdrawal-suspension-hack');
    eq(a.published, '2026-11-27T18:00:00.000Z');
    eq(a.categories, ['NEWS', 'Binance', 'binance hack']);
    eq(a.summary, 'Binance said its withdrawal recovery work is complete and the suspension tied to the Oct. 29 hack has been fully lifted, as researchers track North Korean launderers moving the stolen funds.');
    eq(a.image, 'https://bitcoinmagazine.com/wp-content/uploads/2026/11/Binance-Says-6.34-Billion-Hack-Began-With-Fake-Job-Interview-.jpg');
    eq(b.title, 'Russia’s VTB Opens Bitcoin Trading as Central Bank Finalizes Crypto Test', '&#8217; inside CDATA decoded');
    eq(c.title, 'Peter St. Onge: “Massively Bullish” for Bitcoin if Fed Abandons 2% Inflation Target');
    eq(c.image, 'https://img.youtube.com/vi/m1MlydKvsJI/hqdefault.jpg', 'first <img> in the summary');
    eq(c.summary, 'Inflation is back near 4%, the Fed is hiking, and Peter St.');
  } },
  { name: 'parseFeed: Atom (GitHub releases) — escaped HTML content, <updated> date, media:thumbnail', fn() {
    const items = parseFeed(FX.bitcoinCore, GH_FEED);
    eq(items.length, 3);
    eq(items[0].title, 'Bitcoin Core 31.3');
    eq(items[0].link, 'https://github.com/bitcoin/bitcoin/releases/tag/v31.3');
    eq(items[0].published, '2026-11-20T11:29:43.000Z');
    eq(items[0].summary, 'Bitcoin Core version 31.3 is now available from: https://bitcoincore.org/bin/bitcoin-core-31.3/');
    eq(items[0].image, 'https://avatars.githubusercontent.com/u/863730?s=60&v=4');
    eq(parseFeed(FX.bitcoinCore).map((i) => i.source), ['Release notes from bitcoin', 'Release notes from bitcoin', 'Release notes from bitcoin'], 'no feed -> feed <title>');
  } },
  { name: 'parseFeed: Federal Reserve RSS (CDATA pubDate; summary that repeats the title is dropped)', fn() {
    const items = parseFeed(FX.fed, feed('fed'));
    eq(items.length, 3);
    eq(items[0].title, "Minutes of the Board's discount rate meetings on October 19 and October 28, 2026", '&#39; decoded');
    eq(items[0].published, '2026-11-24T19:00:00.000Z');
    eq(items[0].link, 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261124a.htm');
    eq(items[2].title, 'Federal Reserve issues FOMC statement');
    eq(items[2].summary, '');
    eq(items[2].categories, ['Monetary Policy']);
  } },
  { name: 'parseFeed: entities, double-encoding, CDATA HTML, scripts and images', fn() {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Synthetic &amp; Co</title>
      <item><title>AT&amp;T&#8217;s &#x2019;bet&#x2019; on Bitcoin&nbsp;&hellip; &amp;#8217;quoted&#8217; &#146;cp1252&#146; &#xFFFFFF; &bogus;</title>
      <link>https://example.com/a?utm_source=x&amp;id=7</link>
      <pubDate>Sat, 28 Nov 2026 10:00:00 +0530</pubDate>
      <description><![CDATA[<p>Hello <b>world</b> &amp; friends&#8230;</p><script>alert(1)</script><style>p{color:red}</style><img src="https://img.example/x.png?a=1&amp;b=2"><br/>Line&nbsp;two</p>]]></description>
      <category><![CDATA[Bitcoin]]></category><category>Markets &amp; Macro</category>
      </item></channel></rss>`;
    const [it] = parseFeed(xml);
    eq(it.title, 'AT&T’s ’bet’ on Bitcoin … ’quoted’ ’cp1252’ &#xFFFFFF; &bogus;');
    eq(it.link, 'https://example.com/a?utm_source=x&id=7');
    eq(it.published, '2026-11-28T04:30:00.000Z');
    eq(it.summary, 'Hello world & friends… Line two');
    eq(it.image, 'https://img.example/x.png?a=1&b=2');
    eq(it.categories, ['Bitcoin', 'Markets & Macro']);
    eq(it.source, 'Synthetic & Co', 'channel title when no feed is given');
    eq(decodeEntities('&lt;b&gt; &amp;amp; &#x1F600; &#0; &unknown;'), '<b> &amp; 😀 &#0; &unknown;', 'single pass, invalid refs kept');
    eq(cleanText('<p>A</p><p>B&nbsp;&nbsp;C</p><!-- note --><svg><text>x</text></svg>'), 'A B C');
  } },
  { name: 'parseFeed: long summaries are cut to 320 chars with an ellipsis', fn() {
    const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
    const [it] = parseFeed(`<rss><channel><item><title>Long</title><link>https://x.example/long</link><description>&lt;p&gt;${words}&lt;/p&gt;</description></item></channel></rss>`, { name: 'X' });
    ok(it.summary.length <= 320, `length ${it.summary.length}`);
    ok(it.summary.endsWith('…'), 'ellipsis');
    ok(it.summary.startsWith('word0 word1'), 'escaped HTML stripped');
    ok(!/\sword\d*…$/.test(it.summary) || /word\d+…$/.test(it.summary), 'cut at a word boundary');
  } },
  { name: 'parseFeed: missing fields and garbage never throw', fn() {
    const xml = `<rss><channel>
      <item><title>No link or date here</title></item>
      <item><description>No title and no link</description></item>
      <item><title></title><guid isPermaLink="true">https://example.com/guid-only</guid></item>
      <item><title>Bad date</title><link>https://example.com/b</link><pubDate>someday soon</pubDate></item>
    </channel></rss>`;
    const items = parseFeed(xml, { name: 'T' });
    eq(items.length, 3, 'the item with neither title nor link is dropped');
    eq([items[0].link, items[0].published, items[0].image, items[0].summary], ['', null, null, '']);
    eq(items[1].link, 'https://example.com/guid-only', 'permalink guid used as link');
    eq(items[2].published, null);
    for (const bad of [null, undefined, 42, {}, [], '', 'plain text', '<html><body>nope</body></html>', '<rss><channel><item><title>Unclosed', '<feed><entry>']) {
      ok(Array.isArray(parseFeed(bad)), `parseFeed(${JSON.stringify(bad)}) returns an array`);
    }
    eq(parseFeed(`<rss>${'<item><title>Bitcoin note</title></item>'.repeat(300)}</rss>`).length, 200, 'item cap');
  } },
  { name: 'parseDate: RFC 822, ISO 8601 and epoch inputs; zone-less times are UTC', fn() {
    eq(parseDate('Sat, 28 Nov 2026 13:55:00 +0000'), '2026-11-28T13:55:00.000Z');
    eq(parseDate('Fri, 27 Nov 2026 21:46:03 +0530'), '2026-11-27T16:16:03.000Z');
    eq(parseDate('Wed, 28 Oct 2026 18:00:00 GMT'), '2026-10-28T18:00:00.000Z');
    eq(parseDate('Thu, 26 Nov 2026 10:00:00 EST'), '2026-11-26T15:00:00.000Z');
    eq(parseDate('28 Nov 26 13:55 GMT'), '2026-11-28T13:55:00.000Z');
    eq(parseDate('Wed, 7 Oct 2026 18:00:00 GMT'), '2026-10-07T18:00:00.000Z');
    eq(parseDate('Nov 28, 2026 1:55 PM'), '2026-11-28T13:55:00.000Z');
    eq(parseDate('2026-11-27T18:00:00Z'), '2026-11-27T18:00:00.000Z');
    eq(parseDate('2026-11-27T18:00:00+05:30'), '2026-11-27T12:30:00.000Z');
    eq(parseDate('2026-11-27 18:00:00'), '2026-11-27T18:00:00.000Z');
    eq(parseDate('2026-11-27'), '2026-11-27T00:00:00.000Z');
    eq(parseDate(1764324000), parseDate(1764324000000), 'seconds and milliseconds');
    eq(parseDate('1795860000'), '2026-11-28T10:00:00.000Z');
    for (const bad of ['yesterday', '', null, undefined, '2026-13-45', '1800-01-01', {}, NaN]) eq(parseDate(bad), null, `parseDate(${String(bad)})`);
  } },

  // -------------------------------------------------------------------------------------- ids/dedupe
  { name: 'itemId: stable short hash of the canonical link (tracking params stripped) or the title', fn() {
    const a = itemId({ link: 'https://cointelegraph.com/news/x?utm_source=rss_feed&utm_medium=rss' });
    eq(a, itemId({ link: 'https://www.cointelegraph.com/news/x/' }));
    ok(a !== itemId({ link: 'https://cointelegraph.com/news/y' }), 'different links differ');
    ok(/^n[0-9a-z]{1,12}$/.test(a), `short id ${a}`);
    eq(itemId({ link: 'https://example.com/a' }), 'n27w3f6gej', 'same value in every JS engine');
    eq(itemId({ title: 'Hello, World!' }), itemId({ title: 'hello world' }), 'title fallback ignores case/punctuation');
    eq(canonicalLink('https://www.Example.com/path/?utm_source=a&b=2&a=1#frag'), 'example.com/path?a=1&b=2');
    eq(canonicalLink('https://news.google.com/rss/articles/CBM123?oc=5'), 'news.google.com/rss/articles/CBM123');
    ok(typeof itemId(null) === 'string' && typeof itemId(42) === 'string', 'garbage in, id out');
  } },
  { name: 'dedupe: same story across sources (utm link variants and near-identical titles)', fn() {
    const items = [
      { title: 'Bitcoin slides below $60,000 as ETF outflows hit record $5.78 billion', link: 'https://news.google.com/rss/articles/abc?oc=5', published: '2026-11-28T08:17:59Z', summary: '', image: null, source: 'NiftyTrader' },
      { title: 'Ethereum devs schedule Glamsterdam upgrade for Hoodi testnet', link: 'https://www.theblock.co/eth', published: '2026-11-28T08:20:00Z', summary: 'Dec. 15', image: null, source: 'The Block' },
      { title: 'Bitcoin Slides Below $60K as ETF Outflows Hit a Record $5.78 Billion', link: 'https://www.coindesk.com/markets/btc-slides?utm_source=rss', published: '2026-11-28T08:30:00Z', summary: 'Spot ETFs bled again.', image: 'https://img.example/btc.jpg', source: 'CoinDesk' },
      { title: 'BTC slides under 60K (copy)', link: 'https://coindesk.com/markets/btc-slides/', published: '2026-11-28T09:00:00Z', summary: '', image: null, source: 'CoinDesk mirror' },
    ];
    const out = dedupe(items);
    eq(out.length, 2);
    const btc = out[0];
    eq(btc.link, 'https://www.coindesk.com/markets/btc-slides?utm_source=rss', 'most complete copy kept');
    eq(btc.published, '2026-11-28T08:17:59Z', 'dated at the earliest sighting');
    eq(btc.source, 'CoinDesk');
    eq(btc.alsoIn, ['NiftyTrader', 'CoinDesk mirror']);
    eq(out[1].title, 'Ethereum devs schedule Glamsterdam upgrade for Hoodi testnet');
    eq(dedupe(out), out, 'idempotent');
    eq(dedupe([item('Bitcoin rises above $60,000 today'), item('Bitcoin falls below $60,000 today')]).length, 2, 'opposite headlines are not merged');
    eq(dedupe(null), []);
  } },
  { name: 'dedupe on real fixtures: Google News copies merge into the direct publisher item', fn() {
    const raw = [...parseFeed(FX.coindesk, feed('coindesk')), ...parseFeed(FX.decrypt, feed('decrypt')), ...parseFeed(FX.googleNews, feed('gnews-crypto'))];
    const out = analyzeAll(raw);
    eq(out.length, raw.length - 2, 'WLFI (CoinDesk) and "Could AI Break Bitcoin?" (Decrypt) duplicates removed');
    const wlfi = out.filter((i) => /WLFI plunges/.test(i.title));
    eq(wlfi.length, 1);
    eq(wlfi[0].link, 'https://www.coindesk.com/markets/2026/11/28/trump-linked-crypto-token-wlfi-plunges-over-50');
    ok(wlfi[0].image && wlfi[0].summary, 'kept the copy with image + summary');
  } },

  // ------------------------------------------------------------------------------------ asset tagging
  { name: 'tagAssets: tickers, names and cashtags in canonical order', fn() {
    eq(tagAssets('Bitcoin hits $100K as ETH and $SOL follow; XRP lags'), ['BTC', 'ETH', 'XRP', 'SOL']);
    for (const t of ['spot bitcoin ETF inflows', '$BTC breakout', 'Satoshi Nakamoto wallet moves', 'BTCUSD perp funding', 'Saylor adds more']) eq(tagAssets(t), ['BTC'], t);
    for (const t of ['Vitalik Buterin proposes a fix', 'Ether staking demand', 'Glamsterdam testnet date set', 'ETH/USD slips']) eq(tagAssets(t), ['ETH'], t);
    for (const t of ['Ripple Labs expands in Asia', 'XRPL lending vote passes', "Ripple's RLUSD grows"]) eq(tagAssets(t), ['XRP'], t);
    eq(tagAssets(['Bitcoin ETF', 'Solana unlock']), ['BTC', 'SOL'], 'array input');
    eq(tagAssets('Bitcoin and Solana', ['BTC']), ['BTC'], 'limited to tracked assets');
  } },
  { name: 'tagAssets: false positives (SOL in other languages/words, Bitcoin Cash, ETH Zurich, ripple effect)', fn() {
    for (const t of ['El sol brilla en Madrid', 'Sol Campbell joins the board', 'A solution for console solidity', 'EL SOL SALE HOY EN MADRID', 'sol y sombra']) eq(tagAssets(t), [], t);
    eq(tagAssets('SOL ETF filing lands'), ['SOL'], 'upper-case SOL');
    eq(tagAssets('buy $sol now'), ['SOL'], 'cashtag');
    eq(tagAssets('SOL PRICE PUMPS AS TRADERS PILE IN'), ['SOL'], 'shouty headline with crypto context');
    eq(tagAssets('Bitcoin Cash rallies 8%'), [], 'BCH is not BTC');
    eq(tagAssets('ETH Zurich researchers publish AI paper'), [], 'university');
    eq(tagAssets('Either way, the ripple effect of tariffs is clear'), [], 'either / ripple effect');
    eq(tagAssets('Tether mints USDT'), [], '"ether" inside "Tether"');
    eq(tagAssets(null), []);
  } },
  { name: 'tagTopics: broad market news maps to topics', fn() {
    has(tagTopics('Fed holds rates as CPI cools and the dollar index slips'), 'macro');
    has(tagTopics('SEC sues crypto exchange over unregistered securities'), 'regulation');
    has(tagTopics('USDT supply hits a record high'), 'stablecoin');
    const t = tagTopics('Crypto market sheds $200 billion as liquidations top $1 billion');
    has(t, 'market');
    has(t, 'liquidation');
    has(tagTopics('Coinbase suffers outage, halts withdrawals'), 'security');
    has(tagTopics('Coinbase suffers outage, halts withdrawals'), 'exchange');
    has(tagTopics('BlackRock files for another spot ETF'), 'etf');
    has(tagTopics('Treasury yields jump to a 3-month high'), 'macro');
    ok(Object.keys(TOPICS).length >= 14 && TOPICS.etf.rules.every((r) => r.re instanceof RegExp && typeof r.why === 'string'), 'TOPICS shape');
  } },

  // ---------------------------------------------------------------------------- sentiment and impact
  { name: 'ETF flows: inflows bullish, outflows bearish, approval bullish/high', fn() {
    const inflow = A('Spot bitcoin ETFs log $1.2 billion in weekly inflows');
    eq([inflow.sentimentLabel, inflow.impact, inflow.assets], ['bullish', 'high', ['BTC']]);
    has(inflow.topics, 'etf');
    const outflow = A('Ether ETFs bleed $400 million as outflows hit a fourth straight day');
    eq([outflow.sentimentLabel, outflow.assets], ['bearish', ['ETH']]);
    has(outflow.topics, 'etf');
    const approval = A('SEC approves spot Solana ETFs');
    eq([approval.sentimentLabel, approval.impact, approval.assets], ['bullish', 'high', ['SOL']]);
    ok(approval.impactScore >= 0.8, `approval impact ${approval.impactScore}`);
    eq(approval.effect, 'Bullish for SOL — an ETF approval opens the door to fresh institutional demand for SOL');
  } },
  { name: 'Regulation: SEC lawsuit/appeal bearish vs legal win / dropped case bullish', fn() {
    const suit = A('SEC sues Ripple executives over XRP sales');
    eq([suit.sentimentLabel, suit.assets, suit.impact], ['bearish', ['XRP'], 'high']);
    has(suit.topics, 'regulation');
    const appeal = A('SEC files fresh appeal in Ripple case');
    eq(appeal.sentimentLabel, 'bearish');
    eq(appeal.effect, 'Bearish for XRP — a fresh appeal prolongs legal uncertainty, which usually weighs on XRP in the short term');
    const win = A('Ripple wins case against the SEC');
    eq([win.sentimentLabel, win.assets], ['bullish', ['XRP']]);
    const dropped = A('SEC drops lawsuit against Coinbase');
    eq([dropped.sentimentLabel, dropped.scope], ['bullish', 'market']);
    ok(dropped.effect.startsWith('Market-wide: '), dropped.effect);
  } },
  { name: 'Hack/exploit: bearish with high impact', fn() {
    const hack = A('Hackers drain $120 million from Solana DeFi protocol in bridge exploit');
    eq([hack.sentimentLabel, hack.impact, hack.assets], ['bearish', 'high', ['SOL']]);
    has(hack.topics, 'hack');
    ok(hack.sentiment <= -0.5, `sentiment ${hack.sentiment}`);
    ok(hack.reasons.some((r) => /hack/.test(r)), hack.reasons.join('; '));
  } },
  { name: 'Macro: hot CPI bearish, cool CPI bullish, market-wide effect on BTC and ETH', fn() {
    const hot = A('US CPI comes in hotter than expected at 3.4%');
    eq([hot.sentimentLabel, hot.impact, hot.scope, hot.assets], ['bearish', 'high', 'market', []]);
    has(hot.topics, 'macro');
    eq(hot.effect, 'Market-wide: a hot CPI print lowers rate-cut odds, which tends to weigh on BTC and ETH');
    const cool = A('Cooler-than-expected CPI print boosts rate-cut bets');
    eq([cool.sentimentLabel, cool.impact, cool.scope], ['bullish', 'high', 'market']);
    eq(cool.effect, 'Market-wide: a cooler CPI print tends to lift BTC and ETH');
  } },
  { name: 'Macro: rate cut bullish, hikes/hawkish bearish, "Fed" alone neutral', fn() {
    const cut = A('Fed cuts rates by 25 basis points');
    eq([cut.sentimentLabel, cut.impact], ['bullish', 'high']);
    const hike = A('Powell signals more rate hikes as Fed stays hawkish');
    eq(hike.sentimentLabel, 'bearish');
    const fed = A('Fed officials meet this week');
    eq([fed.sentimentLabel, fed.sentiment, fed.scope], ['neutral', 0, 'market']);
    has(fed.topics, 'macro');
    ok(fed.impact !== 'high', 'a plain Fed mention is not high impact');
    const dollar = A('Strong dollar and rising Treasury yields pressure crypto');
    eq([dollar.sentimentLabel, dollar.scope], ['bearish', 'market']);
  } },
  { name: 'Whales: coins to exchanges bearish, withdrawals from exchanges bullish', fn() {
    const toEx = A('Whale moves 5,000 BTC to Binance');
    eq([toEx.sentimentLabel, toEx.assets, toEx.impact], ['bearish', ['BTC'], 'medium']);
    has(toEx.topics, 'whale');
    const fromEx = A('Whales withdraw 200,000 ETH from Coinbase');
    eq([fromEx.sentimentLabel, fromEx.assets], ['bullish', ['ETH']]);
  } },
  { name: 'Stablecoin depeg: bearish, high impact, market-wide', fn() {
    const depeg = A('USDe loses its dollar peg, sliding to $0.92');
    eq([depeg.sentimentLabel, depeg.impact, depeg.scope], ['bearish', 'high', 'market']);
    has(depeg.topics, 'stablecoin');
    ok(depeg.impactScore >= 0.85, `impact ${depeg.impactScore}`);
  } },
  { name: 'Liquidations: long liquidations bearish, short squeeze bullish', fn() {
    const longs = A('Bitcoin longs liquidated as $900 million is wiped out in an hour');
    eq([longs.sentimentLabel, longs.assets], ['bearish', ['BTC']]);
    has(longs.topics, 'liquidation');
    const squeeze = A('Short squeeze sends XRP 15% higher');
    eq([squeeze.sentimentLabel, squeeze.assets], ['bullish', ['XRP']]);
    has(squeeze.topics, 'liquidation');
  } },
  { name: 'Partnerships bullish/low, token unlocks bearish, institutional buying bullish, delistings bearish', fn() {
    const partner = A('Ripple partners with a regional bank on cross-border payments');
    eq([partner.sentimentLabel, partner.impact, partner.assets], ['bullish', 'low', ['XRP']]);
    const unlock = A('Solana faces $2 billion token unlock next week');
    eq([unlock.sentimentLabel, unlock.assets], ['bearish', ['SOL']]);
    has(unlock.topics, 'unlock');
    const buy = A('MicroStrategy buys 10,000 more bitcoin');
    eq([buy.sentimentLabel, buy.assets], ['bullish', ['BTC']]);
    const delist = A('Coinbase to delist XRP trading pairs');
    eq([delist.sentimentLabel, delist.assets], ['bearish', ['XRP']]);
  } },
  { name: 'Negations: "not approved" turns bearish, "no hack"/"denies hack" are not bearish', fn() {
    const notApproved = A('SEC has not approved a spot XRP ETF yet');
    eq(notApproved.sentimentLabel, 'bearish');
    eq(notApproved.effect, 'Bearish for XRP — no ETF approval yet, which disappoints bulls');
    ok(notApproved.reasons.some((r) => /negated/.test(r)), 'reason mentions negation');
    const noHack = A('Kraken says no hack occurred and customer funds are safe');
    ok(noHack.sentimentLabel !== 'bearish' && noHack.sentiment > 0, `no hack: ${noHack.sentiment}`);
    const denies = A('Binance denies hack rumors');
    eq(denies.sentimentLabel, 'neutral');
    eq(denies.effect, 'Market-wide: the news plays down hack fears');
    ok(denies.impactScore < A('Binance hacked for $400 million').impactScore, 'negated hack is lower impact');
  } },
  { name: 'Headline words weigh more than summary words', fn() {
    const inTitle = A('SEC sues Ripple executives over XRP sales', 'Markets update');
    const inSummary = A('Markets update', 'SEC sues Ripple executives over XRP sales');
    ok(inTitle.sentiment < inSummary.sentiment && inSummary.sentiment < 0, `${inTitle.sentiment} vs ${inSummary.sentiment}`);
    ok(inTitle.impactScore > inSummary.impactScore, 'impact too');
    const side = A('Bitcoin price drops below $59K as Anthropic joins tech stock rebound');
    eq(side.sentimentLabel, 'bearish', 'the main clause beats the "as ..." side clause');
  } },
  { name: 'Real headlines: recovery stories, old hacks, other coins and off-topic items', fn() {
    const lifted = analyzeItem(parseFeed(FX.bitcoinmagazine, feed('bitcoinmagazine'))[0]);
    ok(lifted.sentimentLabel !== 'bearish', `withdrawals restored after a hack: ${lifted.sentimentLabel}`);
    eq(lifted.effect, 'Market-wide: restored withdrawals ease fears of contagion');
    const cd = parseFeed(FX.coindesk, feed('coindesk')).map((it) => analyzeItem(it));
    eq(cd[1].sentimentLabel, 'neutral', 'hack postmortem = old news');
    eq(cd[1].effect, 'Market-wide: the hack itself is old news');
    eq([cd[2].scope, cd[2].assets], ['other', []], 'WLFI headline: ether in the summary does not make it ETH news');
    ok(cd[2].effect.startsWith('Little direct effect on BTC, ETH, XRP or SOL'), cd[2].effect);
    const pigeons = analyzeItem(parseFeed(FX.decrypt, feed('decrypt'))[0]);
    eq([pigeons.scope, pigeons.sentimentLabel, pigeons.impact], ['none', 'neutral', 'low']);
    const xrp = analyzeItem(parseFeed(FX.googleNewsMacro, feed('gnews-macro'))[1]);
    eq(xrp.assets, ['XRP']);
    ok(/^Mixed for XRP — /.test(xrp.effect), xrp.effect);
  } },
  { name: 'analyzeItem: shape, ranges and garbage input', fn() {
    const a = A('Bitcoin price falls 3% as ETF outflows continue');
    for (const k of ['id', 'assets', 'topics', 'scope', 'sentiment', 'sentimentLabel', 'impact', 'impactScore', 'effect', 'reasons']) ok(k in a, `has ${k}`);
    ok(a.sentiment >= -1 && a.sentiment <= 1 && Math.round(a.sentiment * 100) === a.sentiment * 100, 'sentiment -1..1, 2dp');
    ok(a.impactScore >= 0 && a.impactScore <= 1, 'impactScore 0..1');
    ok(['bullish', 'bearish', 'neutral'].includes(a.sentimentLabel) && ['high', 'medium', 'low'].includes(a.impact), 'labels');
    ok(a.reasons.length > 0 && a.reasons.every((r) => typeof r === 'string' && r.length < 100), 'short reasons');
    eq(a.title, 'Bitcoin price falls 3% as ETF outflows continue', 'original fields kept');
    const src = item('Bitcoin breaks out');
    const frozen = JSON.stringify(src);
    analyzeItem(src);
    eq(JSON.stringify(src), frozen, 'input not mutated');
    for (const bad of [null, undefined, 42, 'text', [], { title: 42, summary: { x: 1 }, categories: 'nope' }]) {
      const r = analyzeItem(bad);
      ok(r && r.sentiment === 0 && r.sentimentLabel === 'neutral' && typeof r.effect === 'string', `analyzeItem(${JSON.stringify(bad)})`);
    }
  } },
  { name: 'analyzeItem is idempotent (the browser re-analyzes server items)', fn() {
    const pool = [...allFixtureItems(), item('SEC has not approved a spot XRP ETF yet'), item('Whale moves 5,000 BTC to Binance', 'More coins moved later.')];
    for (const it of pool) {
      const once = analyzeItem(it);
      eq(analyzeItem(once), once, it.title);
      eq(analyzeItem(JSON.parse(JSON.stringify(once))), once, `${it.title} (after JSON round trip)`);
    }
    const all = analyzeAll(pool);
    eq(analyzeAll(all), all, 'analyzeAll twice');
  } },
  { name: 'analyzeAll: newest first, deduped, invalid entries skipped', fn() {
    const out = analyzeAll([
      item('Old: Bitcoin dips', '', { published: '2026-11-27T10:00:00Z' }),
      null, 'junk', { summary: 'no title, no link' },
      item('Newest: Bitcoin jumps', '', { published: '2026-11-28T12:00:00Z' }),
      item('Undated: XRP news', '', { published: null }),
      item('Middle: Ether climbs', '', { published: '2026-11-28T09:00:00Z' }),
      item('Newest: Bitcoin jumps', '', { published: '2026-11-28T12:00:00Z' }),
    ]);
    eq(out.map((i) => i.title), ['Newest: Bitcoin jumps', 'Middle: Ether climbs', 'Old: Bitcoin dips', 'Undated: XRP news']);
    eq(analyzeAll('nope'), []);
  } },

  // ---------------------------------------------------------------------------------------- mood
  { name: 'marketMood: impact-weighted per asset, market-wide items count half, window respected', fn() {
    const now = Date.parse('2026-11-28T12:00:00Z');
    const items = [
      item('Spot bitcoin ETFs see record $1.1 billion inflows', '', { published: '2026-11-28T11:00:00Z' }),
      item('Bitcoin price dips slightly', '', { published: '2026-11-28T11:30:00Z' }),
      item('Hackers drain $200 million from XRP bridge', '', { published: '2026-11-28T10:00:00Z' }),
      item('US CPI comes in cooler than expected', '', { published: '2026-11-28T09:00:00Z' }),
      item('SEC sues Ripple over XRP sales', '', { published: '2026-11-27T01:00:00Z' }), // outside the 6h window
      item('Fidelity files for Chainlink ETF', '', { published: '2026-11-28T11:45:00Z' }), // other coin: ignored
    ];
    const mood = marketMood(items, { hours: 6, now });
    eq(mood.overall.count, 4);
    const [etf, dip, hack, cpi] = items.slice(0, 4).map((it) => analyzeItem(it));
    const w = (x) => Math.max(0.05, x.impactScore);
    const btc = (etf.sentiment * w(etf) + dip.sentiment * w(dip) + cpi.sentiment * w(cpi) * 0.5) / (w(etf) + w(dip) + w(cpi) * 0.5 + 0.25);
    near(mood.byAsset.BTC.score, Math.round(btc * 100) / 100, 0.011, 'BTC weighted score');
    eq([mood.byAsset.BTC.count, mood.byAsset.BTC.bullish, mood.byAsset.BTC.bearish], [3, 2, 1]);
    eq(mood.byAsset.BTC.label, 'bullish', 'high-impact ETF inflows outweigh a low-impact dip');
    eq([mood.byAsset.XRP.label, mood.byAsset.XRP.count], ['bearish', 2]);
    ok(mood.byAsset.ETH.score > 0 && mood.byAsset.ETH.count === 1, 'ETH only sees the market-wide CPI item');
    eq(Object.keys(mood.byAsset), NEWS_ASSETS);
    ok(mood.topTopics.length > 0 && mood.topTopics.every((t) => TOPICS[t.topic] && ['bullish', 'bearish', 'neutral'].includes(t.direction)), 'topTopics');
    ok(mood.topTopics.every((t, i, arr) => i === 0 || arr[i - 1].count >= t.count), 'sorted by count');
    eq(marketMood(items, { hours: 72, now }).overall.count, 5, 'wider window');
  } },
  { name: 'marketMood: empty and garbage input', fn() {
    const m = marketMood([], { now: Date.parse(T0) });
    eq(m.overall, { score: 0, label: 'neutral', count: 0, bullish: 0, bearish: 0 });
    eq(m.byAsset.SOL.count, 0);
    eq(m.topTopics, []);
    eq(marketMood(null).overall.count, 0);
  } },

  // ------------------------------------------------------------------------------- price reaction
  { name: 'priceReaction: move since the candle that contains the headline', fn() {
    const t0 = Date.UTC(2026, 10, 28, 10) / 1000;
    const candles = [
      { time: t0, open: 100, high: 105, low: 99, close: 104 },
      { time: t0 + 3600, open: 104, high: 109, low: 103, close: 108 },
      { time: t0 + 7200, open: 108, high: 111, low: 107, close: 110 },
    ];
    const opts = { now: Date.parse('2026-11-28T12:30:00Z') };
    eq(priceReaction({ published: '2026-11-28T10:30:00Z' }, candles, 112, opts), { pct: 12, from: 100, to: 112 });
    eq(priceReaction({ published: '2026-11-28T11:00:00Z' }, candles, 99.84, opts), { pct: -4, from: 104, to: 99.84 }, 'boundary belongs to the new candle');
    eq(priceReaction({ published: '2026-11-28T12:10:00Z' }, candles, null, opts), { pct: 1.85, from: 108, to: 110 }, 'falls back to last close');
    const shuffled = [candles[2], candles[0], { ...candles[1], time: candles[1].time * 1000 }];
    eq(priceReaction({ published: '2026-11-28T10:30:00Z' }, shuffled, 112, opts), { pct: 12, from: 100, to: 112 }, 'unsorted, ms timestamps');
  } },
  { name: 'priceReaction: edge cases return null', fn() {
    const t0 = Date.UTC(2026, 10, 28, 10) / 1000;
    const candles = [{ time: t0, open: 100, close: 101 }, { time: t0 + 3600, open: 101, close: 102 }];
    const now = Date.parse('2026-11-28T12:30:00Z');
    eq(priceReaction({ published: '2026-11-28T09:59:00Z' }, candles, 105, { now }), null, 'before the first candle');
    eq(priceReaction({ published: '2026-11-28T13:00:00Z' }, candles, 105, { now }), null, 'after now');
    eq(priceReaction({ published: '2026-11-28T12:10:00Z' }, candles, 105, { now }), null, 'after the last candle closed');
    eq(priceReaction({ published: null }, candles, 105, { now }), null);
    eq(priceReaction({ published: '2026-11-28T10:30:00Z' }, [], 105, { now }), null);
    eq(priceReaction(null, null, null), null);
    eq(priceReaction({ published: '2026-11-28T10:30:00Z' }, [{ time: t0, open: 0, close: 0 }], 105, { now }), null, 'bad candle');
    eq(priceReaction({ published: '2026-11-28T10:20:00Z' }, [{ time: t0, open: 100, close: 102 }], 103, { now: Date.parse('2026-11-28T10:30:00Z') }), { pct: 3, from: 100, to: 103 }, 'single live candle');
    const gappy = [{ time: t0, open: 100, close: 101 }, { time: t0 + 3600, open: 101, close: 102 }, { time: t0 + 4 * 3600, open: 110, close: 111 }];
    eq(priceReaction({ published: '2026-11-28T12:30:00Z' }, gappy, 121, { now: Date.parse('2026-11-28T15:00:00Z') }), { pct: 10, from: 110, to: 121 }, 'data gap: first price after the news');
  } },

  // ------------------------------------------------------------------------------------ LLM brief
  { name: 'briefPrompt: grounded, 4–6 bullets, per-asset effect, not financial advice', fn() {
    const items = allFixtureItems();
    const p = briefPrompt(items, { assets: ['BTC', 'ETH', 'XRP', 'SOL'] });
    ok(typeof p.system === 'string' && typeof p.user === 'string', 'two strings');
    ok(/4 to 6/.test(p.system) && /Not financial advice/.test(p.system), 'bullets + disclaimer');
    ok(/Do not invent/.test(p.system), 'no invented facts');
    ok(/BTC, ETH, XRP, SOL/.test(p.system), 'per-asset effect requested');
    ok(p.user.includes('BTC (Bitcoin)') && p.user.includes('SOL (Solana)'), 'asset names');
    ok(p.user.includes('Bitcoin Slides Below $60,000 as ETF Outflows Hit Record $5.78 Billion'), 'headline included');
    ok(!p.user.includes('Pigeons'), 'off-topic items left out');
    eq(briefPrompt(items, { assets: ['BTC', 'ETH', 'XRP', 'SOL'] }), p, 'deterministic');
    const few = briefPrompt(items, { max: 3 });
    eq((few.user.match(/^\d+\. \[/gm) || []).length, 3, 'max respected');
    ok(!/XRP/.test(briefPrompt(items, { assets: ['BTC'] }).system), 'custom asset list');
    ok(/No headlines/.test(briefPrompt([]).user) && typeof briefPrompt(null).system === 'string', 'empty input');
  } },

  // ------------------------------------------------------------------------------------ API handler
  { name: 'api/news: GET returns analyzed items from every feed with cache headers', async fn() {
    const net = fakeNet();
    const handler = createNewsHandler({ fetchImpl: net.fetchImpl, now: () => NOW, env: {} });
    const r = await call(handler);
    eq(r.status, 200);
    eq(r.headers['cache-control'], 'public, s-maxage=300, stale-while-revalidate=600');
    ok(/application\/json/.test(r.headers['content-type']), 'json');
    eq(r.json.updatedAt, '2026-11-28T16:30:00.000Z');
    eq(r.json.nextUpdateAt, '2026-11-28T16:35:00.000Z');
    eq(r.json.sources.length, FEEDS.length);
    ok(r.json.sources.every((s) => s.ok && s.count > 0 && !('error' in s)), JSON.stringify(r.json.sources));
    eq(net.feedCalls(), FEEDS.length);
    const init = net.calls[0].init;
    ok(/Mozilla\/5\.0/.test(init.headers['User-Agent']) && init.redirect === 'follow' && init.signal, 'browser UA, redirects, abort signal');
    const items = r.json.items;
    ok(items.length >= 15 && items.length <= 80, `item count ${items.length}`);
    ok(items.every((it, i) => i === 0 || Date.parse(items[i - 1].published) >= Date.parse(it.published)), 'newest first');
    ok(items.every((it) => Date.parse(it.published) >= NOW - 72 * 3600e3), 'last 72 hours only (old Fed releases dropped)');
    ok(items.every((it) => it.id && it.effect && it.sentimentLabel && it.scope !== 'none'), 'analyzed; off-topic dropped');
    ok(!items.some((it) => /Pigeons/.test(it.title)), 'off-topic Decrypt story dropped');
    eq(items.filter((it) => /WLFI plunges/.test(it.title)).length, 1, 'deduped across sources');
    has(items.map((it) => it.source), 'Finimize', 'Google News publisher');
  } },
  { name: 'api/news: in-memory cache — a second call within 5 minutes does not refetch', async fn() {
    let t = NOW;
    const net = fakeNet();
    const handler = createNewsHandler({ fetchImpl: net.fetchImpl, now: () => t, env: {} });
    const first = await call(handler);
    t += 4 * 60 * 1000;
    const second = await call(handler);
    eq(net.feedCalls(), FEEDS.length, 'no refetch');
    eq(second.json.updatedAt, first.json.updatedAt);
    eq(second.json.items.length, first.json.items.length);
    t += 60 * 1000 + 1;
    const third = await call(handler);
    eq(net.feedCalls(), 2 * FEEDS.length, 'refetched after 5 minutes');
    eq(third.json.updatedAt, new Date(t).toISOString());
    const [a, b] = await Promise.all([call(createNewsHandler({ fetchImpl: net.fetchImpl, now: () => t, env: {} })), Promise.resolve(null)]);
    ok(a.status === 200 && b === null, 'fresh handler works');
  } },
  { name: 'api/news: concurrent requests share one fetch', async fn() {
    const net = fakeNet();
    const handler = createNewsHandler({ fetchImpl: net.fetchImpl, now: () => NOW, env: {} });
    const [a, b, c] = await Promise.all([call(handler), call(handler), call(handler)]);
    eq([a.status, b.status, c.status], [200, 200, 200]);
    eq(net.feedCalls(), FEEDS.length);
  } },
  { name: 'api/news: failing feeds are reported in sources, never fatal', async fn() {
    const net = fakeNet({ failing: { theblock: 'http', decrypt: 'throw', fed: 'html', cointelegraph: 'hang' } });
    const handler = createNewsHandler({ fetchImpl: net.fetchImpl, now: () => NOW, env: {}, timeoutMs: 30 });
    const r = await call(handler);
    eq(r.status, 200);
    const by = Object.fromEntries(r.json.sources.map((s) => [s.id, s]));
    eq([by.theblock.ok, by.theblock.count, by.theblock.error], [false, 0, 'HTTP 503']);
    eq([by.decrypt.ok, by.decrypt.error], [false, 'fetch failed']);
    eq([by.fed.ok, by.fed.error], [false, 'Not an RSS/Atom feed']);
    ok(!by.cointelegraph.ok && /timed out/i.test(by.cointelegraph.error), `timeout: ${by.cointelegraph.error}`);
    ok(by.coindesk.ok && by.bitcoinmagazine.ok, 'healthy feeds ok');
    ok(r.json.items.length > 0, 'items from the healthy feeds');
    ok(!r.json.items.some((it) => it.source === 'The Block' || it.source === 'Cointelegraph'), 'nothing from failed feeds');
  } },
  { name: 'api/news: all feeds failing -> 502 (not cached); stale copy served if we have one', async fn() {
    const down = fakeNet({ failing: { '*': 'http' } });
    const handler = createNewsHandler({ fetchImpl: down.fetchImpl, now: () => NOW, env: {} });
    const r = await call(handler);
    eq(r.status, 502);
    ok(typeof r.json.error === 'string' && r.json.error.length > 0, 'error message');
    eq(r.headers['cache-control'], 'no-store');
    await call(handler);
    eq(down.feedCalls(), 2 * FEEDS.length, 'failures are retried, not cached');

    let t = NOW;
    let failing = {};
    const flaky = fakeNet();
    const fetchImpl = (url, init) => (failing['*'] ? down.fetchImpl(url, init) : flaky.fetchImpl(url, init));
    const h2 = createNewsHandler({ fetchImpl, now: () => t, env: {} });
    const good = await call(h2);
    t += 6 * 60 * 1000;
    failing = { '*': true };
    const stale = await call(h2);
    eq(stale.status, 200);
    eq(stale.json.stale, true);
    eq(stale.json.items.length, good.json.items.length);
    eq(stale.headers['cache-control'], 'public, s-maxage=60');
  } },
  { name: 'api/news: ?brief=1 calls the OpenAI-compatible endpoint once per 5 minutes', async fn() {
    let t = NOW;
    const brief = '- BTC: ETF outflows and hike fears keep pressure on price.\n- Watch Friday jobs data.\nNot financial advice.';
    const net = fakeNet({ llm: llmReply(brief) });
    const handler = createNewsHandler({ fetchImpl: net.fetchImpl, now: () => t, env: { LLM_API_KEY: 'sk-test-123' } });
    const r = await call(handler, { query: { brief: '1' } });
    eq(r.status, 200);
    eq(r.json.brief, brief);
    eq(r.json.briefAt, '2026-11-28T16:30:00.000Z');
    ok(!('briefError' in r.json), 'no error');
    const [llm] = net.llmCalls();
    eq(llm.url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    eq(llm.init.method, 'POST');
    eq(llm.init.headers.Authorization, 'Bearer sk-test-123');
    const body = JSON.parse(llm.init.body);
    eq([body.model, body.temperature, body.messages.map((m) => m.role)], ['gemini-2.5-flash', 0.3, ['system', 'user']]);
    ok(/Not financial advice/.test(body.messages[0].content), 'system prompt');
    ok(body.messages[1].content.includes('ETF Outflows'), 'headlines in the user prompt');
    t += 2 * 60 * 1000;
    const again = await call(handler, { url: '/api/news?brief=1' });
    eq(again.json.brief, brief, 'query string parsed from req.url too');
    eq(net.llmCalls().length, 1, 'brief cached');
    const plain = await call(handler);
    ok(!('brief' in plain.json) && !('briefError' in plain.json), 'no brief unless asked');
  } },
  { name: 'api/news: LLM_BASE_URL / LLM_MODEL overrides, brief omitted without a key, LLM errors reported', async fn() {
    const net = fakeNet({ llm: llmReply('- ok\nNot financial advice.') });
    const custom = createNewsHandler({ fetchImpl: net.fetchImpl, now: () => NOW, env: { LLM_API_KEY: 'k', LLM_BASE_URL: 'https://llm.example/v1/', LLM_MODEL: 'test-model' } });
    await call(custom, { query: { brief: 'true' } });
    eq(net.llmCalls()[0].url, 'https://llm.example/v1/chat/completions');
    eq(JSON.parse(net.llmCalls()[0].init.body).model, 'test-model');

    const noKeyNet = fakeNet({ llm: llmReply('never') });
    const noKey = createNewsHandler({ fetchImpl: noKeyNet.fetchImpl, now: () => NOW, env: {} });
    const r = await call(noKey, { query: { brief: '1' } });
    eq(r.status, 200);
    ok(!('brief' in r.json), 'brief omitted');
    ok(/LLM_API_KEY/.test(r.json.briefError), r.json.briefError);
    eq(noKeyNet.llmCalls().length, 0);

    const errNet = fakeNet({ llm: async () => ({ ok: false, status: 500, text: async () => 'upstream exploded for key sk-secret' }) });
    const broken = createNewsHandler({ fetchImpl: errNet.fetchImpl, now: () => NOW, env: { LLM_API_KEY: 'sk-secret' } });
    const e = await call(broken, { query: { brief: '1' } });
    eq(e.status, 200);
    ok(!('brief' in e.json) && /LLM HTTP 500/.test(e.json.briefError), e.json.briefError);
    ok(!e.json.briefError.includes('sk-secret'), 'API key never echoed');
    ok(e.json.items.length > 0, 'news still served');
    await call(broken, { query: { brief: '1' } });
    eq(errNet.llmCalls().length, 1, 'failed brief not retried within the window');

    const emptyNet = fakeNet({ llm: llmReply('   ') });
    const empty = await call(createNewsHandler({ fetchImpl: emptyNet.fetchImpl, now: () => NOW, env: { LLM_API_KEY: 'k' } }), { query: { brief: '1' } });
    ok(/empty/.test(empty.json.briefError), 'empty completion');
  } },
  { name: 'api/news: limits — 25 items per feed, 80 in total, last 72 hours only', async fn() {
    const feeds = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: `Feed ${id}`, url: `https://${id}.example/rss`, kind: 'rss' }));
    const ADJ = ['quiet', 'heavy', 'sudden', 'steady', 'rare', 'early', 'late', 'broad', 'thin', 'sharp', 'mild', 'wild', 'calm'];
    const NOUN = ['flows', 'miners', 'options', 'funding', 'basis', 'premium', 'volume', 'spreads', 'orders', 'fees', 'blocks'];
    const PLACE = ['Tokyo', 'London', 'Dubai', 'Mumbai', 'Zurich', 'Seoul', 'Lagos', 'Austin', 'Paris', 'Oslo', 'Lima', 'Perth', 'Cairo', 'Doha', 'Riga', 'Kyiv', 'Quito'];
    const xml = Object.fromEntries(feeds.map((f, fi) => [f.id, rssOf(f.name, Array.from({ length: 40 }, (_, i) => ({
      title: `Bitcoin ${ADJ[(i + fi) % ADJ.length]} ${NOUN[(i * 3 + fi) % NOUN.length]} seen in ${PLACE[(i * 5 + fi * 7) % PLACE.length]} desk ${f.id}${i}`,
      link: `https://${f.id}.example/n/${i}`,
      at: NOW - (i < 35 ? i * 60 * 60 * 1000 : 80 * 3600 * 1000),
    })))]));
    const net = fakeNet({ xml, feeds });
    const r = await call(createNewsHandler({ fetchImpl: net.fetchImpl, now: () => NOW, env: {}, feeds }));
    eq(r.status, 200);
    eq(r.json.items.length, 80);
    eq(r.json.sources.map((s) => s.count), [40, 40, 40, 40], 'count = items parsed');
    for (const f of feeds) ok(r.json.items.filter((it) => it.source === f.name).length <= 25, `${f.id} capped at 25`);
    ok(r.json.items.every((it) => Date.parse(it.published) >= NOW - 72 * 3600e3), '72h window');
  } },
  { name: 'api/news: only GET/HEAD (405 otherwise), OPTIONS preflight, HEAD has no body', async fn() {
    const net = fakeNet();
    const handler = createNewsHandler({ fetchImpl: net.fetchImpl, now: () => NOW, env: {} });
    const post = await call(handler, { method: 'POST' });
    eq(post.status, 405);
    eq(post.json.error, 'Use GET');
    eq(net.feedCalls(), 0, 'no fetch for rejected methods');
    const pre = await call(handler, { method: 'OPTIONS' });
    eq([pre.status, pre.json], [204, null]);
    const head = await call(handler, { method: 'HEAD' });
    eq([head.status, head.json], [200, null]);
    eq(head.headers['access-control-allow-origin'], '*');
  } },
];

export default { name: 'news', tests };
