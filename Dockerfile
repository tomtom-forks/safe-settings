FROM node:20-alpine
## Patch OS packages (zlib etc.): image scans flag them, not only the app's own dependencies
RUN apk upgrade --no-cache
WORKDIR /opt/safe-settings
ENV NODE_ENV production
## Set the Labels
LABEL version="1.0" \
      description="Probot app which is a modified version of Settings Probot GitHub App" \
      maintainer="GitHub Professional Services <services@github.com>"

## These files are copied separately to allow updates
## to the image to be as small as possible
COPY  package*.json /opt/safe-settings/
COPY  index.js /opt/safe-settings/
COPY  lib /opt/safe-settings/lib

## Install the app and dependencies
## then drop npm, npx and yarn: the app does not need them at run time, and their
## bundled packages (tar, brace-expansion, ...) are flagged by image scans
RUN npm ci && npm cache clean --force && \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
           /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

## This app will listen on port 3000
EXPOSE 3000

USER node

## Same command as `npm start` (package.json), run without npm.
## This does not start properly in the exec ['...'] format, so stick with the shell form
CMD ./node_modules/.bin/probot run ./index.js
