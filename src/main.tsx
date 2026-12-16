import { createRoot } from 'react-dom/client'
import App from './App'
import './theme.css'
import './style.css'
import './editor/editor.css'
import './components/preferences.css'

createRoot(document.getElementById('root')!).render(<App />)
