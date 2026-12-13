// Jest config for the two component tests (AccentCycle.test.js,
// DatePicker.test.js). They use react-dom/client + act, no testing
// library — the same pattern they ran under react-scripts. Babel
// transforms the ESM/JSX sources (Next.js itself uses SWC, but the
// tests run outside `next build`).
module.exports = {
  testEnvironment: "jsdom",
  roots: ["<rootDir>/src"],
  testMatch: ["**/*.test.js"],
  transform: {
    "^.+\\.jsx?$": ["babel-jest", {presets: ["@babel/preset-env", "@babel/preset-react"]}],
  },
  // CSS / asset imports in components under test resolve to nothing.
  moduleNameMapper: {
    "\\.(css|less|scss|sass)$": "<rootDir>/scripts/jest-style-mock.js",
  },
};
