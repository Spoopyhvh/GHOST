const choice = 1;
export function select() {
  switch (choice) {
    case 1:
      let choice = 2;
      return choice;
  }
}

const value = 3;
class Holder {
  static {
    var value = 4;
    this.mark = value;
  }
  static self() { return Holder; }
}
const saved = Holder;
Holder = null;
export const observed = [saved.mark, value, saved.self() === saved];
