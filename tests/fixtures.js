// Minimal response bodies that mirror the real Instamart widget structure.

const grid = (title, gridElements) => ({
  "@type": "type.googleapis.com/swiggy.gandalf.widgets.v2.GridWidget",
  header: title ? { title } : null,
  gridElements,
});

export function homePage({ nextOffset = "", categories = [], collections = [] } = {}) {
  const cards = [];
  if (categories.length) {
    cards.push({
      card: {
        card: grid("GROCERY & KITCHEN", {
          infoWithStyle: {
            info: categories.map((name) => ({
              description: name,
              action: { link: `swiggy://stores/instamart/category-listing?categoryName=${name}&storeId=1&offset=0` },
            })),
          },
        }),
      },
    });
  }
  if (collections.length) {
    // Real feeds also nest widgets under cardList.cards[].card
    cards.push({
      cardList: {
        cards: [
          {
            card: grid("SHOP BY STORE", {
              infoWithStyle: {
                info: collections.map(([layoutId, customerPage]) => ({
                  description: "",
                  action: {
                    link: `swiggy://stores/instamart/campaign-collection/mxn?layoutId=${layoutId}&customerPage=${customerPage}`,
                  },
                })),
              },
            }),
          },
        ],
      },
    });
  }
  return { data: { statusMessage: "", pageOffset: { nextOffset }, cards } };
}

export function productItem(id, { inStock = true } = {}) {
  return {
    productId: `P${id}`,
    displayName: `Product ${id}`,
    brand: "NOICE",
    inStock,
    variations: [
      {
        skuId: `SKU${id}`,
        spinId: `SPIN${id}`,
        quantityDescription: "200 g",
        displayName: `Product ${id}`,
        brandName: "NOICE",
        imageIds: [`NI_CATALOG/IMAGES/${id}.png`],
        price: {
          mrp: { currencyCode: "INR", units: "130", nanos: 0 },
          offerPrice: { currencyCode: "INR", units: "109", nanos: 500000000 },
        },
        inventory: { inStock },
      },
    ],
  };
}

export function collectionPage({ nextOffset = "", ids = [] } = {}) {
  return {
    data: {
      pageOffset: { nextOffset },
      cards: [
        { card: { card: { "@type": "SearchBar" } } },
        { card: { card: grid(null, { infoWithStyle: { items: ids.map((id) => productItem(id)) } }) } },
      ],
    },
  };
}

/**
 * category-listing/v2 body. `tabs` is [[name, filterId], ...]; only the tab
 * named in `selected` carries the given product ids, like the real API.
 */
export function categoryListingPage({ tabs, selected, ids = [] }) {
  return {
    data: {
      pageOffset: null,
      cards: [
        {
          card: {
            card: {
              "@type": "type.googleapis.com/swiggy.im.v1.NavigationCard",
              navigationTabs: tabs.map(([name, filterId]) => ({
                name,
                deepLink: `/api/v1/instamart/category_listing_filter?categoryName=X&filterName=${name}&filterId=${filterId}&offset=0`,
                cards:
                  name === selected
                    ? [{ gridElements: { infoWithStyle: { items: ids.map((id) => productItem(id)) } } }]
                    : [],
              })),
            },
          },
        },
      ],
    },
  };
}
