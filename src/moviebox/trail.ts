// The addresses visited in this run and the place among them. The browser keeps this list to
// itself, and a control that leads back has to know where the person came from.

/** The page and detail an address names, without its options. The empty start address is Discover's. */
export function placeOf(address: string) {
  return address.replace(/^#\/?/, "").split("?")[0] || "discover";
}

export function createTrail(first: string, start = 0) {
  const visited: (string | undefined)[] = [];
  let place = start;
  visited[place] = first;
  return {
    /** A new address after the current one. What lay ahead is dropped, as the browser drops it. */
    add(address: string) {
      place += 1;
      visited.length = place;
      visited[place] = address;
      return place;
    },
    /** The current address changed without a new entry. */
    swap(address: string) {
      visited[place] = address;
      return place;
    },
    /** The browser stepped to an entry it already had. */
    move(to: number, address: string) {
      place = to;
      visited[place] = address;
    },
    /** The address one step back, when this run saw it. */
    previous: () => (place > 0 ? visited[place - 1] : undefined),
    place: () => place,
  };
}
