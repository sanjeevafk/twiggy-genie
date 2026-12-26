/** Single service layer shared by the MCP tools, the REST API and the web agent. */
export { getProfile } from './profile';
export { searchRestaurants, getMenu } from './restaurants';
export { addToCart, viewCart, loadCart, fingerprintOfLines } from './cart';
export { previewOrder, placeOrder, trackOrder, cancelOrder, listOrders, getPastOrderPreferences, deriveTimeline } from './orders';
export { createUserWithProfile, resolveCity, pickCityAddress } from './users';
