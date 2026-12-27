// Everything that depends on how the Instamart website is built.
// If the site changes, this is the first file to check.

export const selectors = {
  openLocationPicker: "[data-testid=DEFAULT_ADDRESS_CONTAINER]",
  useCurrentLocation: "[data-testid=set-gps-button]",
  currentAddress: "[data-testid=address-line]", // in the header once a location is set
  openSearch: "[data-testid=search-container]",
  searchInput: "[data-testid=search-page-header-search-bar-input]",
  productCard: "a[data-testid=item-collection-card-full]",
  addButton: "[data-testid=buttonpair-add]",
};

export const paths = {
  selectLocation: "/api/instamart/home/select-location/v2",
  search: "/api/instamart/search/v2",
};

export const loginPrompt = /log ?in to continue|log in with phone number|session expired\. please log ?in/i;
