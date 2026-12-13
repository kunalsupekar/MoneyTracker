// Spending categories, guessed from the merchant or note. The first matching rule wins; you can
// change any entry's category in the app, and add merchants here when a guess keeps being wrong.
export const CATEGORIES = ['Food', 'Groceries', 'Shopping', 'Travel', 'Fuel', 'Bills', 'Entertainment',
  'Health', 'Education', 'Personal', 'Family', 'Payment gateway', 'Other'];

const RULES = [
  ['Food',          /swiggy|zomato|restaurant|caf[eé]|domino|pizza|kfc|mcdonald|burger|starbucks|chai|biryani|dine|eatclub|box8|bakery|haldiram|food/i],
  ['Groceries',     /blinkit|zepto|instamart|bigbasket|big basket|dmart|d-mart|grocer|grofers|jiomart|reliance fresh|supermarket|kirana|milk|dairy|chicken|mutton|meat|fish|egg|vegetable|fruit|provision|general store/i],
  ['Fuel',          /petrol|diesel|fuel|hpcl|bpcl|indian ?oil|iocl|shell|nayara|filling station/i],
  ['Travel',        /uber|\bola\b|rapido|irctc|makemytrip|goibibo|cleartrip|indigo|air ?india|vistara|akasa|spicejet|redbus|yatra|airbnb|\boyo\b|hotel|metro|fastag|toll|parking|cab|flight|train/i],
  ['Entertainment', /netflix|prime ?video|hotstar|spotify|youtube|bookmyshow|\bpvr\b|inox|steam|playstation|sony ?liv|zee5|apple\.com|google ?play|movie/i],
  ['Bills',         /airtel|\bjio\b|vodafone|\bvi\b|bsnl|electricity|bescom|msedcl|mahadiscom|tata ?power|adani|broadband|fibernet|recharge|\bbill\b|\bgas\b|\bdth\b|tata ?play|insurance|\blic\b|\bemi\b/i],
  ['Health',        /pharma|apollo|medplus|1mg|netmeds|hospital|clinic|diagnostic|doctor|practo|cult\.?fit|gym|medical/i],
  ['Shopping',      /amazon|flipkart|myntra|ajio|meesho|nykaa|tata ?cliq|decathlon|ikea|croma|reliance digital|lifestyle|shoppers stop|zara|\bh&m\b|uniqlo|westside|mall/i],
  ['Education',     /udemy|coursera|course|school|college|tuition|kindle|exam/i],
  ['Personal',      /salon|\bspa\b|urban ?company|barber|laundry|grooming/i],
  // last, so a known merchant behind the gateway (e.g. "Swiggy via Razorpay") still gets its own category
  ['Payment gateway', /razorpay|\bpayu\b|cashfree|ccavenue|billdesk|paytm|phonepe|pine ?labs|juspay|easebuzz|instamojo|stripe|paypal|payment gateway/i],
];

export function guessCategory(text, fallback = 'Other') {
  for (const [name, re] of RULES) if (re.test(text || '')) return name;
  return fallback;
}

/** A category the client sent, if it is one we know; otherwise null. */
export const knownCategory = v => (CATEGORIES.includes(v) ? v : null);
