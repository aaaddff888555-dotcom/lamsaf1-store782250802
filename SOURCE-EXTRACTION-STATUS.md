# Lamsa source extraction

This marker triggers the repository workflow that extracts the reviewed source archive from the `main` branch into this development branch. The workflow excludes private environment files, local dependencies, ZIP archives, and GitHub workflow definitions. It never changes the live Supabase database.
