import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { CrashBoundary } from './components/Crash'
import { watchCrashes } from './crash'
import './styles.css'

watchCrashes()

const root = document.getElementById('root')
if (!root) throw new Error('No #root element in index.html')
createRoot(root).render(<StrictMode><CrashBoundary><App /></CrashBoundary></StrictMode>)
