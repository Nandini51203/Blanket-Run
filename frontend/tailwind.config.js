/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        navy: {
          50: '#f0f4f8',
          100: '#d9e2ec',
          200: '#bcccdc',
          300: '#9fb3c8',
          400: '#829ab1',
          500: '#627d98',
          600: '#486581',
          700: '#334e68',
          800: '#243b53',
          900: '#102a43',
          950: '#0a1929'
        },
        ice: {
          50: '#f2f9fd',
          100: '#e1f2fb',
          200: '#bce3f7',
          300: '#84cef0',
          400: '#47b4e6',
          500: '#1e99d4'
        },
        cream: {
          50: '#fefcf8',
          100: '#fbf7ee',
          200: '#f5ecda',
          300: '#ebdcc0'
        },
        ember: {
          50: '#fff6ed',
          100: '#ffead5',
          500: '#f97316',
          600: '#ea580c',
          700: '#c2410c'
        }
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif']
      }
    }
  },
  plugins: []
};
