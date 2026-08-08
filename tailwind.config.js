/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        background: 'hsl(220 7% 8%)',
        foreground: 'hsl(0 0% 92%)',
        card: 'hsl(220 6% 12%)',
        cardForeground: 'hsl(0 0% 92%)',
        primary: 'hsl(24 100% 52%)',
        primaryForeground: 'hsl(24 100% 98%)',
        secondary: 'hsl(220 5% 18%)',
        secondaryForeground: 'hsl(0 0% 95%)',
        muted: 'hsl(220 5% 18%)',
        mutedForeground: 'hsl(220 5% 55%)',
        accent: 'hsl(220 5% 18%)',
        accentForeground: 'hsl(0 0% 95%)',
        destructive: 'hsl(0 84% 60%)',
        destructiveForeground: 'hsl(0 0% 98%)',
        border: 'hsl(220 4% 20%)',
        input: 'hsl(220 4% 20%)',
        ring: 'hsl(24 100% 52%)',
      },
    },
  },
  plugins: [],
}